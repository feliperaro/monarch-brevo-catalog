# Brevo Agent-Ready Catalog — Design

Status: drafted by Claude from the Monarch/LatamCent brief (`Monarch Take Home Brief LatamCent.pdf`). The user skipped the
design Q&A and went straight to planning, so every decision below not quoted from the brief is **Claude's call** and
open to correction.

## Intent

A take-home for a Senior AI Systems Engineer role at Monarch (monarchagents.ai), whose product is a "Product Graph":
a machine-readable map of what a piece of software can do, covering public APIs and hidden endpoints, for AI agents to
use. The brief asks for a small system that, given a product URL (Brevo), discovers business actions (public = in the
documented API, private = only in the signed-in web app) and turns them into a catalog that a **fresh** agent can
execute through chat. Reviewers: an engineering manager. Deadline: 72 hours.

## Requirements (from the brief, verbatim where quoted)

1. **Connect an account:** reviewer enters a product URL; the app identifies the available auth methods and guides
   the reviewer through connecting their own account.
2. **Explore the catalog:** start discovery, follow its progress, browse actions labelled "public, private or both".
3. **Run actions through chat:** plain-language requests, public and private, with results shown. If a key is needed,
   "explain which key to use and where to enter it securely".
   Try it: "Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list."
4. **Fresh agent proof:** a new chat runs at least one private action "programmatically, without clicking through or
   automating the Brevo UI", and shows how the result was verified.
5. **Evaluation:** coverage (more credit as a fresh agent replays more of the catalog), web UI, reliability ("show a
   capture for each private action and mark which a fresh agent repeated"), use of AI.
6. **Ground rules:** "Keep passwords, API keys and session data out of your repository, catalog and examples."
7. **Deliverables:** repo, launch/config/test instructions, the catalog plus evidence of replay, known gaps. The email
   write-up must be in the user's own words: **Claude does not write it.** Claude keeps `NOTES.md` (facts only: what
   was built, tools and models used, what was verified, what failed) for the user to draw on.

## Goals / non-goals / anti-goals

- Goal: the engine is **product-agnostic**. Nothing Brevo-specific in code paths: auth probing, OpenAPI ingest,
  capture, normalization and replay all work from a URL. Brevo is the dataset.
- Goal: private actions replay as plain HTTP with the reviewer's own session cookies and the header recipes learned
  from the capture.
- Goal: evidence on disk (`catalog/brevo/`): redacted captures, replay runs, and a verified/failed/untested status for
  each action.
- Non-goal: multi-user hosting, deployment, auth for the app itself (it runs on the reviewer's machine).
- Non-goal: a UI-path fallback (clicking the UI at execution time is explicitly disallowed).
- Anti-goal: any secret or session value in git, the catalog, captures, replays or logs.
- Anti-goal: "both" claimed without proof. "Both" means a private binding was captured **and** matched to a public
  operation.

## Approaches considered (Claude's call: B)

- **A. Hand-curated Brevo catalog.** Fast, high replay rate, but it fails "design for unfamiliar products" and
  isn't what Monarch sells.
- **B. Generic pipeline: OpenAPI ingest for public, capture-normalize-label for private (chosen).** Public actions come
  from the published spec (`developers.brevo.com/openapi.json`, found via `llms.txt`, ~300 endpoints). Private actions
  come from network traffic captured in a real browser session: a read-only crawl plus a guided recording mode where
  the reviewer performs flows. Traffic is templated, clustered, and labelled by Claude into business actions.
- **C. Fully autonomous LLM browser explorer that also performs writes.** Highest coverage ceiling, but risky (it would
  create or delete real objects on its own), slow, and flaky within 72h. Listed as a known gap / next step.

## Architecture (Claude's calls)

- **Stack:** TypeScript, Node 24, one package. Server: Hono on `@hono/node-server`, SSE for progress. Web: Vite +
  React. Capture: Playwright (Chromium). Tests: Vitest. Search: MiniSearch. Validation: Ajv + Zod.
- **LLM:** Claude via `@anthropic-ai/sdk`, model `claude-opus-5-5` (env `MODEL` overrides). Chat agent: a manual
  Messages-API tool loop, chosen over Managed Agents because tools must run locally next to the reviewer's encrypted
  session, writes need an in-app approval step, and every tool call must be logged as replay evidence. Server-side
  refusal fallbacks enabled (`fallbacks: "default"`). Labelling uses structured outputs.
- **Credentials:** Anthropic credentials come from `ANTHROPIC_API_KEY` in `.env` or `ant auth login`. The Brevo API key
  (Brevo → Settings → SMTP & API → API Keys) is entered in the Connect page, sent once over localhost, and stored
  AES-256-GCM-encrypted in `data/vault.enc` (gitignored) under a key in `.env` `APP_SECRET`. It is never returned to
  the browser. The browser session (Playwright `storageState`) and captured session-header values live in the same
  vault.
- **Agent tool surface:** ~300+ actions can't be raw tools. The agent gets 3 meta-tools: `search_catalog`,
  `describe_action`, `execute_action`. A fresh agent = new chat, system prompt + those tools, no other context.
- **Verification:** deterministic. A write is marked *verified* when a later read action in the same chat returns a
  body containing a distinctive string param from the write (e.g. the email). The UI shows the pairing.

## Catalog format (Claude's call)

One JSON file, `catalog/brevo/catalog.json`, of **business actions**. Each action has 1–2 **bindings**
(public/private) with their own method, URL template, auth kind, JSON-Schema input, and param mapping (path/query/body
JSON pointer). Visibility is derived from its bindings. Private bindings reference capture ids
(`catalog/brevo/captures/<id>.json`, redacted). Replay runs are at `catalog/brevo/replays/<runId>.json`. JSON Schema
inputs map directly onto tool-use schemas, and the business-action layer is what an agent reasons over.

## Left to the builder

UI styling, the exact crawl budget, the stop-word lists for search, the wording of the system prompt, and fixture
contents.
