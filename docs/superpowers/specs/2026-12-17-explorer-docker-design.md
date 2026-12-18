# Upgrades after PR #1: live proof, Claude explorer, clean evidence, Docker — Design

Status: built from the brainstorm on 2026-12-17. "User:" marks the user's decisions; everything else is Claude's call
and open to correction. Base design: `2026-12-17-brevo-agent-catalog-design.md` (still valid where not changed here).

## Intent

The goal is to get the Senior AI Systems Engineer job (LatamCent posting for a US startup building "an AI agent that
learns unfamiliar enterprise apps and data on its own"). User: the reviewer must come away believing **"I can ship
real agent systems end to end."** That means someone else can run it, every action is a real call with a checked
result, failures are honest, and the evidence is on disk.

PR #1 built the whole base plan (336 public actions, crawler, recording, labelling, chat, 151 tests), but nothing has
run against real Brevo yet. This design covers what is left.

## Checkpoints (order of work)

1. **Live proof** on the user's Brevo account: API key and web session connected, flows recorded, a fresh agent runs
   one private action and verifies it, the Eduardo prompt works. This comes first because it answers the open risk
   (does Brevo accept a replayed write with cookies only?).
2. **Clean evidence:** captures and replays keep structure, not the user's data.
3. **Claude explorer:** Claude explores the signed-in app itself, inside hard safety rules. Recording stays as the fallback.
4. **Docker with an in-app browser view,** plus the AWS option.
5. **Evidence run, metrics, docs.** Then the user writes the email.

If time runs short, cut in this order: metrics, second-account test, embedded viewer. The explorer goes last.

## Decisions

- **User: Claude explores, with recording as fallback.** Approach A (Claude's pick; the user moved on to the plan
  without choosing): the Anthropic SDK **tool runner** (`client.beta.messages.toolRunner` + `betaZodTool`) with
  page-level Playwright tools: `snapshot` (numbered interactive elements plus optional screenshot), `click`, `fill`,
  `goto`, `finish`. Rejected: computer use (slower, costlier, safety only sees pixels and keystrokes) and the Claude
  Agent SDK (a second heavy harness, with safety as hooks around someone else's tools).
- **Safety is enforced in code, not the prompt,** at two layers:
  - Typed text into a form must start with `mc-test-`, or equal `TEST_EMAIL`, or go into a search box.
  - A network guard (Playwright route) on first-party non-GET requests:
    - Destructive and send-like requests pass only when they target an object the explorer created.
    - Updates pass only on its own objects.
    - Creates pass only with `mc-test-` data.
    - Read-like POSTs pass.
    - Everything else is aborted, and the agent is told why.

  The network guard works whatever the UI language (the user's Brevo is in Portuguese).
- **User: sending is limited to a test email to the user's own address** (`TEST_EMAIL` in `.env`, never committed).
- **Budget:** step cap (default 120 tool calls) and token cap, both shown live. At the end the explorer deletes what
  it created, and a deterministic check lists anything left behind.
- **Provenance:** each private action records `discoveredBy: crawl | explorer | recording`.
- **Evidence keeps structure, not values.** Committed capture and replay response bodies become shapes (`"<string>"`,
  `"<integer>"`). Request bodies keep only test values (`mc-test-…`, `@example.com`, numbers, booleans). A replay
  keeps `verifiedBy` plus the distinctive test value that proved it (`evidence`). The full data stays in memory only.
- **User: reviewers run it themselves with one Docker command,** with the browser shown in the app. The image has Node
  24, Chromium, Xvfb, x11vnc and noVNC. Login, recording and the explorer open on the virtual display, and Connect and
  Catalog embed the viewer while a browser task runs. Ports are published only on `127.0.0.1`. `data/` and `catalog/`
  are volumes. `npm run dev` stays.
- **User: AWS option, no hosting.** `CLAUDE_PROVIDER=bedrock` switches the client to Amazon Bedrock (Mantle client,
  model `anthropic.claude-opus-5-5`, no server-side `fallbacks` there). The README shows running the same image on
  one EC2 instance through an SSH tunnel.
- **User: match the posting's stack where it is natural:** TypeScript, a frontier LLM, an agent framework (the tool
  runner). No Python.
- **Brevo MCP servers** (docs + account) are for building and testing only: endpoint lookups, independent
  verification, `mc-test-` setup and cleanup, and a benchmark against Brevo's own tool list. Never used inside the app.
- **The committed catalog must work on a reviewer's fresh account.** Checked by a second-account run. Discovery is a
  bonus there, not required.
- **Small UI fixes:** Detect shows what it is doing and the elapsed time; action descriptions render without raw
  markdown.
- **Metrics:** the replay report adds tokens, estimated cost and latency per run.

## Non-goals

- Hosted or multi-user deployment.
- OAuth.
- Using Brevo's MCP inside the app.
- Python.
- Serving our catalog as an MCP server (stretch, listed as a gap).

## Anti-goals

- The explorer touching any object it did not create.
- Sending email to anyone but `TEST_EMAIL`.
- The user's data or secrets in committed evidence.
- "Verified" without a distinctive test value.

## Left to the builder

- Prompt wording.
- Snapshot format details.
- Viewer layout.
- The Docker base image tag.
- Exact read-like POST patterns beyond those pinned in the plan.
