# Connect Cards Inside Their Connection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On step 1, the selected connection's row holds its API key and Sign in cards. The cards' long text is replaced by one line each, and a key save refused by Brevo's IP block offers **Open Authorised IPs ↗** and **I approved it, save again**.

**Architecture:** This is a web-only change. `web/src/api.ts` keeps the server's error body on a new `ApiError`, so the API key card can read `ip` from a refused save. `ConnectionList` takes `children` and renders them in the body of the current row. `Connect` passes its detect note and its cards there. The heading and captions above the cards are removed.

**Tech Stack:** React 19, Vite 8, TypeScript, Vitest (node environment, `renderToStaticMarkup` for components).

**Spec:** `docs/superpowers/specs/2026-12-20-connect-cards-design.md`

## Global Constraints

- No server change. `POST /api/connect/apikey` already answers 400 with `{ ok: false, error, ip }` on an IP block (`tests/api.test.ts`, "saving a key from a blocked IP…").
- API key line, Brevo: `Brevo: Settings → SMTP & API → API Keys → Generate a new API key.`; other products: `Create one in the product's API settings.`; then always `Stored encrypted on this machine, never shown again.`
- Sign-in line: `Opens <host> (<options joined by ", ">) in its own window. You sign in; the session is stored encrypted.` Use `in the browser below` when `status.viewerUrl` is set. Leave the parenthesis out when no options were found.
- The shared working tree is also used by the other session. Never check out another branch. Commit on `live-evidence` with `git add <your files>` only, never `git add -A`. Do not edit `server/explore/`, `server/discovery/label.ts`, `server/discovery/job.ts` or `catalog/brevo/catalog.json`.
- After each task, run `npx vitest run tests/web && npm run typecheck`, and run the full `npx vitest run` before each commit.
- Nothing is pushed. Code, commits and docs are in English, with no personal data (use documentation addresses such as `203.0.113.7` and `2001:db8::1`).
- Code freeze is 11:00 (-03). A task not green by then is dropped, not rushed.

## Review Focus

1. **The login browser shown in the page (Docker's noVNC, `viewerUrl` set).** Expected: the sign-in line says "in the browser below", not "in its own window". Pinned in Task 2.
2. **The API server is down, so the proxy answers 502 with no JSON.** Expected: the error reads `HTTP 502` and no IP panel appears. Pinned in Task 1.
3. **A refusal with no readable address** (`{ error: "API key rejected" }`). Expected: plain red text and no panel. Pinned in Task 1.
4. **A product other than Brevo.** Expected: no Brevo menu path in its API key card. Pinned in Task 2.
5. **Two connections, with the current one listed second.** Expected: the cards open under the current row only, never inside a button. Pinned in Task 3.

---

### Task 1: A blocked key save offers the approval panel

**Files:**
- Modify: `web/src/api.ts:20-25` (`req`)
- Modify: `web/src/pages/Connect.tsx:120-160` (`ApiKeyCard`, new `IpApprovalPanel`)
- Modify: `web/src/styles.css` (`.note code`)
- Test: `tests/web/connect-cards.test.ts` (new)

**Interfaces:**
- Produces: `class ApiError extends Error { status: number; body: Record<string, unknown> }`, exported from `web/src/api.ts`. `req` throws it for every non-2xx response; `message` is the same as today (`body.error ?? "HTTP <status>"`). Declare the fields in the class body, not as constructor parameter properties.
- Produces: `blockedIpOf(e: unknown): string | undefined` from `web/src/api.ts`. It returns `e.body.ip` when `e` is an `ApiError` and `ip` is a string.
- Produces: `IpApprovalPanel({ ip, retryLabel, onRetry }: { ip: string; retryLabel: string; onRetry: () => void })`, exported from `web/src/pages/Connect.tsx`.

- [ ] **Step 1: Write the failing tests** in `tests/web/connect-cards.test.ts`

```ts
import { test, expect, vi, afterEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

afterEach(() => vi.unstubAllGlobals());

test("a refused request keeps the server's fields: a blocked key save carries the address", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ ok: false, error: "Blocked: unrecognised IP address. Approve it…", ip: "203.0.113.7" }, { status: 400 }));
  const { api, ApiError, blockedIpOf } = await import("../../web/src/api");
  const e = await api.saveApiKey("brevo", "k").catch((x) => x);
  expect(e).toBeInstanceOf(ApiError);
  expect(e.status).toBe(400);
  expect(e.message).toMatch(/^Blocked: unrecognised IP address\./);
  expect(blockedIpOf(e)).toBe("203.0.113.7");
});

test("no JSON, or no address in it, means no blocked IP", async () => {
  const { api, blockedIpOf } = await import("../../web/src/api");
  vi.stubGlobal("fetch", async () => new Response("Bad Gateway", { status: 502 }));
  const down = await api.saveApiKey("brevo", "k").catch((x) => x);
  expect(down.message).toBe("HTTP 502");
  expect(blockedIpOf(down)).toBeUndefined();
  vi.stubGlobal("fetch", async () => Response.json({ error: "API key rejected" }, { status: 400 }));
  expect(blockedIpOf(await api.saveApiKey("brevo", "k").catch((x) => x))).toBeUndefined();
  expect(blockedIpOf(new Error("x"))).toBeUndefined();
});

test("the approval panel names the address, links to Authorised IPs and offers the given retry", async () => {
  const { IpApprovalPanel } = await import("../../web/src/pages/Connect");
  const html = renderToStaticMarkup(createElement(IpApprovalPanel, { ip: "2001:db8::1", retryLabel: "I approved it, save again", onRetry: () => {} }));
  expect(html).toContain("2001:db8::1");
  expect(html).toContain('href="https://app.brevo.com/security/authorised_ips"');
  expect(html).toContain("Open Authorised IPs ↗");
  expect(html).toContain("I approved it, save again");
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/web/connect-cards.test.ts`
Expected: FAIL. `ApiError` and `blockedIpOf` are not exported, and neither is `IpApprovalPanel`.

- [ ] **Step 3: Implement**
  - In `req`, throw `new ApiError(j.error ?? \`HTTP ${r.status}\`, r.status, j)`.
  - Move the existing approval `<div className="note">` (address, the link, the retry button, the IPv6 hint) into `IpApprovalPanel`. Its button shows `retryLabel` and calls `onRetry`.
  - The saved-key branch renders `IpApprovalPanel` with `retryLabel="I approved it, check again"` and today's re-check as `onRetry`.
  - In `ApiKeyCard` add `const [blocked, setBlocked] = useState<string | null>(null)`.
    - In `save`'s `catch`: if `blockedIpOf(e)` is set, call `setBlocked(ip)` and leave `err` empty; otherwise set `err` as today.
    - On success, call `setBlocked(null)`.
    - While `blocked` is set, below the input row, render `<p className="error">⚠ {displayName(product)} refused the key from this machine's address.</p>`, then `IpApprovalPanel` with `retryLabel="I approved it, save again"` and `onRetry={save}`.
    - The key stays in the field, because `setKey("")` already runs only on success.
  - In the CSS, add `.note code { overflow-wrap: anywhere; }` so that a long IPv6 address wraps inside the card.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/web && npm run typecheck`
Expected: PASS, with no type errors.

- [ ] **Step 5: Commit**

```bash
npx vitest run
git add web/src/api.ts web/src/pages/Connect.tsx web/src/styles.css tests/web/connect-cards.test.ts
git commit -m "fix(connect): a key refused by the IP block offers Open Authorised IPs and save again"
```

### Task 2: One line per card

**Files:**
- Modify: `web/src/pages/Connect.tsx` (`ApiKeyCard`, `SessionCard`: both exported)
- Modify: `web/src/connections.ts:21-24` (remove `methodSource`)
- Test: `tests/web/connect-cards.test.ts`, `tests/web/connections.test.ts:18-22`

**Interfaces:**
- Consumes: `ApiKeyCard` as left by Task 1.
- Produces: `export function ApiKeyCard(...)` and `export function SessionCard(...)`, with the same props as today. `methodSource` is deleted.

- [ ] **Step 1: Write the failing tests** (append to `tests/web/connect-cards.test.ts`; in `connections.test.ts`, delete the two `methodSource` lines and its import, and rename that test `"display names"`)

```ts
const st = (o: object = {}) => ({ apiKey: false, session: { connected: false }, anthropic: true, viewerUrl: null, ...o });
const key = { kind: "apiKey", header: "api-key", guidance: "SPEC GUIDANCE TEXT" } as const;
const web = { kind: "webSession", loginUrl: "https://login.brevo.com/", options: ["password", "google", "apple", "sso"], guidance: "SERVER GUIDANCE TEXT" } as const;
const render = async (name: "ApiKeyCard" | "SessionCard", props: object) =>
  renderToStaticMarkup(createElement((await import("../../web/src/pages/Connect"))[name] as any, { refresh: async () => {}, ...props }));

test("the API key card says which key, where it goes and that it is encrypted, and nothing else", async () => {
  const html = await render("ApiKeyCard", { m: key, product: "brevo", status: st() });
  expect(html).toContain("Brevo: Settings → SMTP &amp; API → API Keys → Generate a new API key.");
  expect(html).toContain("Stored encrypted on this machine, never shown again.");
  expect(html).not.toContain("SPEC GUIDANCE TEXT");
  expect(html).not.toContain("Sent as the");
  const other = await render("ApiKeyCard", { m: key, product: "example", status: st() });
  expect(other).toContain("Create one in the product");
  expect(other).not.toContain("SMTP");
});

test("the sign-in card names the login host and the options Detect found, and nothing else", async () => {
  const html = await render("SessionCard", { m: web, product: "brevo", status: st() });
  expect(html).toContain("Opens login.brevo.com (password, google, apple, sso) in its own window. You sign in; the session is stored encrypted.");
  expect(html).not.toContain("SERVER GUIDANCE TEXT");
  expect(html).not.toContain("internal API");
  const docker = await render("SessionCard", { m: web, product: "brevo", status: st({ viewerUrl: "http://127.0.0.1:6080/vnc.html" }) });
  expect(docker).toContain("in the browser below");
  expect(docker).not.toContain("in its own window");
  expect(await render("SessionCard", { m: { ...web, options: [] }, product: "brevo", status: st() })).toContain("Opens login.brevo.com in its own window.");
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/web/connect-cards.test.ts tests/web/connections.test.ts`
Expected: FAIL. The cards are not exported yet, and the old text is still rendered.

- [ ] **Step 3: Implement**
  - API key card: the `<h3>` stays. Below it goes one `<p className="muted">` with the two sentences from Global Constraints: the Brevo menu path when `product === "brevo"`, otherwise the generic line. Remove the `guidance` paragraph and the old "For Brevo:" paragraph.
  - Sign-in card: the `<h3>` stays. Below it goes one `<p className="muted">` built from `new URL(m.loginUrl).host`, `m.options` and `status?.viewerUrl`. Remove the three paragraphs (the hard-coded Brevo one, "Login page:", and `m.guidance`).
  - Delete `methodSource` from `connections.ts`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/web && npm run typecheck`
Expected: PASS. Typecheck still flags the `methodSource` import in `Connect.tsx` until Task 3 removes the captions. Remove that import here, together with the `methodSource(m)` caption expression, so the step ends clean.

- [ ] **Step 5: Commit**

```bash
npx vitest run
git add web/src/pages/Connect.tsx web/src/connections.ts tests/web/connect-cards.test.ts tests/web/connections.test.ts
git commit -m "feat(connect): each card says in one line which key or login, where, and that it is encrypted"
```

### Task 3: The cards open inside the selected connection

**Files:**
- Modify: `web/src/pages/Connect.tsx:54-117` (`Connect`'s JSX, `ConnectionList`)
- Modify: `web/src/styles.css:105-119`
- Test: `tests/web/connect-list.test.ts`

**Interfaces:**
- Consumes: `ApiKeyCard` and `SessionCard` from Task 2.
- Produces: `ConnectionList({ connections, onSelect, children }: { connections: Connection[]; onSelect: (c: Connection) => void; children?: ReactNode })`.

- [ ] **Step 1: Write the failing test** (append to `tests/web/connect-list.test.ts`)

```ts
test("the selected connection holds its ways to connect; the others stay closed", async () => {
  const { ConnectionList } = await import("../../web/src/pages/Connect");
  const html = renderToStaticMarkup(createElement(ConnectionList,
    { connections: [conn("example", false), conn("brevo", true)], onSelect: () => {} }, createElement("p", null, "CARDS")));
  expect(html.match(/CARDS/g)?.length).toBe(1);
  expect(html.indexOf("CARDS")).toBeGreaterThan(html.indexOf("www.brevo.com"));
  expect(html.indexOf("www.example.com")).toBeLessThan(html.indexOf("www.brevo.com"));
  expect(html).not.toMatch(/<button(?:(?!<\/button>)[\s\S])*CARDS/);
  expect(html.match(/aria-expanded="true"/g)?.length).toBe(1);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/web/connect-list.test.ts`
Expected: FAIL. `CARDS` is not rendered, and there is no `aria-expanded`.

- [ ] **Step 3: Implement**
  - **`ConnectionList`:** each `<li className={\`connection-item ${c.current ? "current" : ""}\`}>` holds today's row button, with `aria-expanded={c.current}` added. Under the button, when `c.current`, add `<div className="connection-body">{children}</div>`.
  - **`Connect`:** pass `{info && <p className="note">{info}</p>}` and the cards grid (`shown.map` to `ApiKeyCard` or `SessionCard`, keyed by `m.kind`) as `ConnectionList`'s children. Delete the `methods-head` `<h3>`, the `.method` wrappers and their eyebrow `<p>`, and the old `info` note under the list. The `err` paragraph stays where it is.
  - **CSS:**
    - Move the row's border, left accent and background from `.connection` and `.connection.current` to `.connection-item` and `.connection-item.current`. `.connection` keeps its grid and becomes borderless and transparent.
    - Add `.connection-body` (padding, a top border in `var(--line)`) and `.connection-body:empty { display: none; }`.
    - Inside the body, `.cards` gets two equal columns, which stack under 800px.
    - Delete `.methods-head`, `.method .eyebrow`, `.method .card` and `.cards:has(.method)`.
    - Change the comment on line 105 to "Connect: one row per connection; the selected one holds its ways to connect".

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/web && npm run typecheck && grep -n "ways to connect\|methods-head\|method .eyebrow" web/src -r`
Expected: PASS, with no type errors. The grep matches only the CSS comment.

- [ ] **Step 5: Commit**

```bash
npx vitest run
git add web/src/pages/Connect.tsx web/src/styles.css tests/web/connect-list.test.ts
git commit -m "feat(connect): the selected connection opens and holds its API key and Sign in cards"
```

### Task 4: Seen in the app, the way a reviewer sees it

**Files:**
- Modify: `.superpowers/review/2026-12-20-reviewer-sim.md` (local notes, gitignored)

- [ ] **Step 1: Build.** Run `npm run build`. Expected: exit 0.
- [ ] **Step 2: Update the simulation clone.** Run `git -C /tmp/claude-1000/s/932579638606/scratchpad/sim/repo pull --ff-only`. Expected: it fast-forwards to the Task 3 commit, and Vite reloads the page at http://127.0.0.1:5183. Start it again with the notes' step 2b if it is not running.
- [ ] **Step 3: Look.** Open step 1 and screenshot it at 1360×900 and at 800px wide. Expected:
  - The cards sit inside the Brevo row.
  - There is no "ways to connect" heading and no captions.
  - Each card shows one line.
  - At 800px the cards stack.
  - Save the screenshots as `.superpowers/review/2026-12-20-reviewer-sim/08-connect-after.jpg` and `09-connect-after-800.jpg`.
- [ ] **Step 4: The blocked save, if this machine's IP is still blocked.** Paste the key and click Save. Expected: the warning line, the address, **Open Authorised IPs ↗** and **I approved it, save again**, with the key still in the field. If the IP is already approved, write "not seen live; pinned by tests/web/connect-cards.test.ts" instead.
- [ ] **Step 5: Notes.** In the notes' findings table, mark #0, #7, #8 and #10 as fixed, with their commit ids.
