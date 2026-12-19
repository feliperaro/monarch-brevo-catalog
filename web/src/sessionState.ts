export type SessionInfo = { connected: boolean; appOrigin?: string; alive?: boolean | null; aliveReason?: string; checkedAt?: string };
export type SessionState = { kind: "none" | "saved" | "alive" | "expired"; pill: string; label: string };

/** What the UI may claim about the web session: green only when the app itself accepted it. */
export function sessionState(s: SessionInfo | undefined): SessionState {
  if (!s?.connected) return { kind: "none", pill: "pill", label: "Not connected" };
  if (s.alive === true) return { kind: "alive", pill: "pill ok", label: "Signed in" };
  if (s.alive === false) return { kind: "expired", pill: "pill warn", label: "Session expired: sign in again" };
  return { kind: "saved", pill: "pill", label: "Session saved (not tested yet)" };
}
