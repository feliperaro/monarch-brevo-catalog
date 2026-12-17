import type { BrowserContext, Request } from "playwright";
import type { RawExchange } from "./normalize";

export type { RawExchange };
const MAX_BODY = 64 * 1024;

/** Records every finished/failed request in a browser context. Bodies are kept only for xhr/fetch. Returns a detach function. */
export function attachRecorder(context: BrowserContext, sink: (e: RawExchange) => void): () => void {
  const onFinished = async (req: Request) => {
    try {
      const type = req.resourceType();
      const res = await req.response();
      const isApi = type === "xhr" || type === "fetch";
      let responseBody: string | undefined;
      if (isApi && res) {
        try { responseBody = (await res.text()).slice(0, MAX_BODY); } catch { /* redirects / evicted */ }
      }
      const frame = req.frame();
      sink({
        at: new Date().toISOString(),
        pageUrl: (() => { try { return frame.url(); } catch { return ""; } })(),
        method: req.method(),
        url: req.url(),
        requestHeaders: await req.allHeaders().catch(() => req.headers()),
        ...(isApi && req.postData() ? { requestBody: req.postData()!.slice(0, MAX_BODY) } : {}),
        status: res?.status() ?? 0,
        responseHeaders: res ? await res.allHeaders().catch(() => res.headers()) : {},
        ...(responseBody !== undefined ? { responseBody } : {}),
        resourceType: type,
      });
    } catch { /* page closed mid-flight */ }
  };
  const onFailed = (req: Request) => {
    sink({ at: new Date().toISOString(), pageUrl: "", method: req.method(), url: req.url(), requestHeaders: req.headers(), status: 0, responseHeaders: {}, resourceType: req.resourceType() });
  };
  context.on("requestfinished", onFinished);
  context.on("requestfailed", onFailed);
  return () => {
    context.off("requestfinished", onFinished);
    context.off("requestfailed", onFailed);
  };
}
