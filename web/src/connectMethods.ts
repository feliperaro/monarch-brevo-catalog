import type { AuthMethod } from "./api";

/** The methods the user acts on. Detect may also find OAuth 2.0 in the spec; the app does not use it, so it is not shown. */
export function shownMethods(found: AuthMethod[] | null): AuthMethod[] {
  return (found ?? []).filter((m) => m.kind === "apiKey" || m.kind === "webSession");
}
