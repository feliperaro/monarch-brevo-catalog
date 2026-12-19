import type { Status } from "./api";
import type { StepId } from "./nav";

export type StepMark = { state: "done" | "attention" | "todo"; hint: string };
type Counts = { public: number; private: number; both: number };

/** What each step still needs, from what the server reports. Null inputs (not loaded yet) read as "to do". */
export function stepState(status: Status | null, catalog: Counts | null, activity: { verified: number } | null): Record<StepId, StepMark> {
  const s = status?.session;
  const connect: StepMark =
    !status || (!status.apiKey && !s?.connected) ? { state: "todo", hint: "Connect your Brevo account: API key and web session." }
    : !status.apiKey ? { state: "attention", hint: "Add the API key for public actions." }
    : status.apiKeyCheck?.ok === false ? { state: "attention", hint: status.apiKeyCheck.ip
        ? `Brevo blocks this machine's IP ${status.apiKeyCheck.ip}: approve it under Security → Authorised IPs.`
        : "The API key was rejected: check it, or paste a new one." }
    : !s?.connected ? { state: "attention", hint: "Sign in to the web session for private actions." }
    : s.alive === true ? { state: "done", hint: "API key and web session connected." }
    : s.alive === false ? { state: "attention", hint: "Web session expired: sign in again." }
    : { state: "attention", hint: "Web session saved but not tested yet: sign in again if actions fail." };
  const discover: StepMark =
    catalog && catalog.private + catalog.both > 0 ? { state: "done", hint: `${catalog.public + catalog.private + catalog.both} actions: ${catalog.public} public · ${catalog.private} private · ${catalog.both} both.` }
    : { state: "todo", hint: catalog?.public ? "Only public actions so far: run discovery to find the private ones." : "Run discovery to build the catalog." };
  const run: StepMark = activity && activity.verified > 0
    ? { state: "done", hint: `${activity.verified} action(s) verified.` }
    : { state: "todo", hint: "Ask the agent for an action in plain language." };
  return { connect, discover, run };
}

export function firstOpenStep(s: Record<StepId, StepMark>): StepId {
  return (["connect", "discover", "run"] as StepId[]).find((id) => s[id].state !== "done") ?? "run";
}

/** The line under the header: only while the step still needs something (a done step's hint repeats what the page shows). */
export const shownHint = (m: StepMark): string | null => (m.state === "done" ? null : m.hint);
