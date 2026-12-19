# Guided UI: the brief's three parts as three steps

Status: approved by the user 2026-12-19 17:30 ("bora simplificar e resolver"). Replaces the earlier "Dashboard home" draft.

## Intent

The user's decision (12-19 17:10): split the guided UX into Connect → Discovery → using the agent, and
follow the brief exactly. The brief's section 02 has three parts, and the screen has the same three:

| Brief | Step | What the reviewer does there |
|---|---|---|
| 02.1 Connect your Brevo account | **1 Connect** | API key (public actions), web session (private actions) |
| 02.2 Explore the catalog | **2 Discover & browse** | start discovery, follow its progress, browse the actions, see public / private / both |
| 02.3 Run actions through chat | **3 Run actions** | the chat; each action shows what ran and how it was verified |

Success: a reviewer who signs in knows where they are, what is done, and what to do next, without
having to read the README first.

## Goals

- Header nav is the three numbered steps, each with its state (✓ done, ⚠ needs attention, · to do) and one
  hint line, e.g. "Web session expired: sign in again".
- The app opens on the first step that isn't done.
- Each step ends with a "Next: <step>" button.
- Step 3 shows, beside the chat, the recent actions with their verified / failed / blocked mark (brief 03/04: "show how
  the result was verified").

- The user's decision (12-19 17:20): the LLM key is the system's, never the user's. It is set once by whoever runs the
  server (`ANTHROPIC_API_KEY` in `.env`, or `ant auth login`), and the user sees the agent ready. The only thing the user
  does is authenticate their own Brevo account (API key + web session). The Claude card leaves Connect: when the
  model is configured nothing is shown; when it is not, one warning line in the header says how to set it
  (`ANTHROPIC_API_KEY` in `.env` or `ant auth login`, then restart).
- Brief 02.1 says "Let reviewers enter a product URL": the URL field stays on Connect, prefilled with
  https://www.brevo.com. `PRODUCT_URL` in `.env` (exists today) only pre-runs Detect, so the cards are already there.
- The user's decision (12-19 17:30): no sign-in and no users in the app. The brief's three parts are the whole app.
  Remove: app login, setup, invites, password change, the Users page, roles and the admin/agent permission split
  (server/auth/*, web Login/AcceptInvite/ChangePassword/Users, tests/auth/*). Keep: the server binds to 127.0.0.1 and
  checks the Host header (DNS-rebinding guard), and every write/delete still asks for approval in the chat. The README
  says the app is meant to run on the reviewer's own machine; a public deploy would need an auth layer in front.

## Non-goals / anti-goals

- No Brevo account tiles, no database, no new UI library, no mobile layout.
- No screen that the brief does not ask for. The Dashboard tab goes away; what it held is moved:
  catalog counts and "verified by a fresh agent" are already on step 2, recent actions go to step 3.

## Approaches

- **A, chosen: three steps as the nav, existing pages reused.** Connect, Catalog and Chat already do each part.
  This changes the shell, adds step state and a side panel. About 1.5–2h, web/ only, so the server does not restart.
- B: one long wizard page. Rejected: steps 2 and 3 are used again and again, not once.
- C: keep the Dashboard as the home page. Rejected: the user wants the brief's structure exactly.

## The design

- `web/src/steps.ts` (pure, tested): `stepState(status, catalog, activity) → { connect, discover, run }`, each
  `{ state: "done" | "attention" | "todo", hint }`.
  - connect: done = API key saved and web session alive; attention = session expired / not tested; todo = nothing saved.
  - discover: done = the catalog has private or both actions; todo otherwise.
  - run: done = at least one verified action in the activity log.
- `nav.ts`: the tabs are `connect`, `discover`, `run`, for everyone.
- Step 3 side panel: the last 8 actions from `/api/dashboard` `activity.recent`, each with its binding
  (public/private) and verified mark; a run id opens its replay.
- Copy follows the brief's words: "Connect your Brevo account", "Explore the catalog", "Run actions through chat".

## Left to the builder

Exact copy of the hints, spacing, how the side panel collapses on a narrow window.
