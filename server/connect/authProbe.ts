import { chromium } from "playwright";
import { findOpenApiSpecs, apiKeySchemes, type OpenAPIDoc } from "../discovery/openapi";
import { productIdFromUrl, registrableDomain } from "../config";

export type LoginOption = "password" | "google" | "apple" | "microsoft" | "sso" | "magicLink";
export type AuthMethod =
  | { kind: "apiKey"; header: string; guidance: string; docsUrl?: string }
  | { kind: "oauth2"; guidance: string }
  | { kind: "webSession"; loginUrl: string; appOrigin?: string; options: LoginOption[]; guidance: string };

export type ProbeResult = { product: string; methods: AuthMethod[]; specUrls: string[]; specs: OpenAPIDoc[] };

type Deps = { fetch?: typeof fetch; renderLogin?: (url: string) => Promise<{ html: string; finalUrl: string }> };

const text = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

export function parseLoginOptions(html: string): LoginOption[] {
  const t = text(html);
  const out: LoginOption[] = [];
  if (/<input[^>]+type=["']?password/i.test(html)) out.push("password");
  if (/(sign|log|continue) (in|up) with google|google sign/i.test(t)) out.push("google");
  if (/(sign|log|continue) (in|up) with apple/i.test(t)) out.push("apple");
  if (/(sign|log|continue) (in|up) with (microsoft|azure|outlook)/i.test(t)) out.push("microsoft");
  if (/\b(saml|sso|single sign[- ]on)\b/i.test(t)) out.push("sso");
  if (/magic link|email me a (link|code)|send (me )?a login link/i.test(t)) out.push("magicLink");
  return out;
}

async function defaultRender(url: string) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForTimeout(3000);
    return { html: await page.content(), finalUrl: page.url() };
  } finally {
    await browser.close();
  }
}

function findLoginUrl(homeHtml: string, base: string): string | undefined {
  for (const m of homeHtml.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    const [href, inner] = [m[1], text(m[2])];
    if (/log ?in|sign ?in/i.test(href) || /^\s*(log ?in|sign ?in)\s*$/i.test(inner)) {
      try { return new URL(href, base).toString(); } catch { /* skip */ }
    }
  }
  return undefined;
}

/** Detect how a user can authenticate to a product: API keys / OAuth from its OpenAPI spec, and the web login page. */
export async function probeAuth(productUrl: string, deps: Deps = {}): Promise<ProbeResult> {
  const f = deps.fetch ?? fetch;
  const url = /^[a-z]+:\/\//i.test(productUrl) ? productUrl : `https://${productUrl}`;
  const home = new URL(url).origin + "/";
  const product = productIdFromUrl(url);
  const methods: AuthMethod[] = [];

  const found = await findOpenApiSpecs(url, f).catch(() => null);
  const specs = found?.specs ?? [];
  const keyScheme = specs.flatMap(apiKeySchemes)[0];
  if (keyScheme) {
    methods.push({
      kind: "apiKey", header: keyScheme.header, docsUrl: found!.urls[0],
      guidance: `${keyScheme.description ? keyScheme.description + " " : ""}Create an API key in your account's developer / API settings and paste it below. The app keeps it encrypted on this machine (data/vault.enc) and never sends it back to the browser.`,
    });
  }
  const oauth = specs.flatMap((s) => Object.values(s.components?.securitySchemes ?? {}))
    .find((s: any) => s.type === "oauth2" || (s.type === "http" && /oauth/i.test(s.description ?? "")));
  if (oauth) methods.push({ kind: "oauth2", guidance: `${(oauth as any).description ?? "OAuth 2.0 is supported."} This demo uses the API key instead; OAuth app registration is out of scope.` });

  let loginUrl: string | undefined;
  try {
    const r = await f(home, { signal: AbortSignal.timeout(20_000) });
    if (r.ok) loginUrl = findLoginUrl(await r.text(), home);
  } catch { /* offline or blocked */ }
  loginUrl ??= `https://app.${registrableDomain(url)}/`;

  let options: LoginOption[] = [];
  let finalUrl = loginUrl;
  try {
    const rendered = await (deps.renderLogin ?? defaultRender)(loginUrl);
    options = parseLoginOptions(rendered.html);
    finalUrl = rendered.finalUrl;
  } catch { /* page could not be rendered: user can still try */ }
  methods.push({
    kind: "webSession", loginUrl: finalUrl, options,
    guidance: "Click \"Open login window\": a browser window opens on the product's login page. Sign in yourself (2FA and captchas are fine), wait until the app's dashboard loads, then click \"I'm signed in\". Your session cookies are stored encrypted and used only to replay private actions.",
  });
  return { product, methods, specUrls: found?.urls ?? [], specs };
}
