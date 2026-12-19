# Users, Roles and Product UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add sign-in with a username and password, `admin` and `agent` roles with invites, permissions the server
enforces on every route, and a UI with the chat first, a dashboard beside it, and an Admin area holding Connect,
Catalog and Users.

**Architecture:**
- **Data:** users and invites are kept in `data/users.json` (scrypt hashes). Sessions live in memory, behind an
  `HttpOnly` `SameSite=Strict` cookie.
- **Permissions:** one table (`server/auth/permissions.ts`) maps every API route to `public`, `any` or `admin`. Hono
  middleware enforces it, and a test walks every route. Chat ownership and the rule that delete and send are admin-only
  are checked separately.
- **Dashboard:** it reads an activity log that the chat appends to (`data/activity.jsonl`).

**Tech Stack:** TypeScript ESM, Hono, React + Vite, Vitest, `node:crypto` (scrypt, randomBytes, timingSafeEqual). No
new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-18-users-roles-design.md`

## Global Constraints

- **No new npm dependencies.** Hashing and tokens come from `node:crypto` only.
- **Passwords:** stored as `scrypt` with a 16-byte random salt and a 64-byte key, encoded `scrypt$<saltHex>$<keyHex>`.
  Compare with `timingSafeEqual`. Minimum length 10 characters.
- **Cookie:** `mc_session=<token>; HttpOnly; SameSite=Strict; Path=/`. The token is 32 random bytes in hex, and a
  session lasts 12 hours.
- **The existing local-only middleware stays first:** the Host, Origin and JSON checks in `server/app.ts`.
- **Status codes:** 401 `{"error":"sign in first"}` with no session. 403 `{"error":"admins only"}` for a role
  mismatch. 403 `{"error":"not your chat"}` for another user's chat.
- **Login errors:** an unknown user and a wrong password return the same error, `invalid username or password`.
- **Files live in `data/`**, which is gitignored: `data/users.json`, `data/activity.jsonl`, `data/workspace.json`.
  Nothing user-related goes under `catalog/`.
- **Language:** code, UI text and docs stay in English.
- **Commits:** messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push or merge without
  asking.
- **Branch:** `users-roles`, cut from `live-evidence`.

## Review Focus

1. **A deactivated user with an open session.** Expected: their next request returns 401, because deactivating ends
   their sessions. The test goes in Task 4.
2. **The last active admin deactivates themselves, or the only admin.** Expected: 400 `cannot remove the last admin`,
   so nobody gets locked out. The test goes in Task 4.
3. **An invite link used twice, expired, or for a deactivated user.** Expected: 400 `invite is invalid or expired`.
   The tests go in Tasks 1 and 4.
4. **SSE and status routes reached without a session.** This covers the discovery events, which carry logs, and the
   streaming of chat messages. Expected: 401 before any stream opens. Task 3's route-matrix test covers it.
5. **A server restart while the UI is open.** Sessions are gone, so every call returns 401. Expected: the UI shows the
   login screen, not a broken page. Task 6 handles this: `api.ts` turns any 401 into an `unauthenticated` event that
   `App` listens for.

---

### Task 1: User store, password hashing and invites

**Files:**
- Create: `server/auth/users.ts`
- Modify: `server/config.ts` (add `paths.users`, `paths.activity`, `paths.workspace` under `data/`)
- Test: `tests/auth/users.test.ts`

**Interfaces:**
- Produces:
  - `type Role = "admin" | "agent"`
  - `type User = { id: string; username: string; role: Role; active: boolean; createdAt: string; passwordHash?: string }`
  - `type PublicUser = Omit<User, "passwordHash"> & { pendingInvite: boolean }`
  - `hashPassword(pw: string): string`
  - `checkPassword(pw: string, hash: string): boolean`
  - `class UserStore` with:
    - `static open(file: string): Promise<UserStore>`
    - `count(): number`
    - `createAdmin(username: string, password: string): Promise<User>`
    - `invite(username: string, role: Role): Promise<{ user: User; token: string }>`
    - `reinvite(userId: string): Promise<string>`
    - `acceptInvite(token: string, password: string): Promise<User>`
    - `verify(username: string, password: string): User | null`
    - `get(id: string): User | undefined`
    - `list(): PublicUser[]`
    - `setActive(id: string, active: boolean): Promise<void>`
    - `setPassword(id: string, oldPw: string, newPw: string): Promise<void>`
  - Invites are stored as a sha256 of the token, never the token itself, with a 72-hour expiry.
  - Usernames match `/^[a-z0-9._-]{3,32}$/` after `trim().toLowerCase()`.
  - Errors are thrown as `AuthError(message)`.

- [ ] **Step 1: Write the failing tests** in `tests/auth/users.test.ts`. Each test opens a store in a temporary
  directory.
  - `hashPassword`:
    - round-trips: `checkPassword("correct horse 1", hashPassword("correct horse 1")) === true`, and the wrong
      password gives `false`
    - two hashes of the same password differ
    - the format matches `/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/`
  - `createAdmin`:
    - works only while `count() === 0`; the second call throws `setup is already done`
    - a password shorter than 10 characters throws `password must be at least 10 characters`
  - `invite`:
    - `invite("Ana", "agent")` stores the username `ana`
    - the invited user cannot sign in until accepted: `verify("ana", …) === null`
    - `acceptInvite(token, "a long password")` lets `verify` return the user
    - the same token used a second time throws `invite is invalid or expired`
  - Invite expiry, with a fake clock: `vi.setSystemTime` set 72 hours and 1 minute later, then `acceptInvite` throws
    `invite is invalid or expired`
  - A duplicate username throws `username is taken`. A bad username (`"a"`, `"x y"`) throws `username must be 3–32 of a-z 0-9 . _ -`
  - A deactivated user: `setActive(id, false)`, then `verify` returns `null`
  - The file never holds the plain password or the token: `readFileSync(file, "utf8")` does not contain either
  - `list()` never includes `passwordHash`, and shows `pendingInvite: true` before acceptance
- [ ] **Step 2: Run the tests to watch them fail.** Run `npx vitest run tests/auth/users.test.ts`. Expected: FAIL,
  because the module is not found.
- [ ] **Step 3: Implement `server/auth/users.ts`** with the interfaces above. Writes are atomic, with a temp file then
  rename, using the existing helper in `server/fsutil.ts` if it has one.
- [ ] **Step 4: Run the tests to watch them pass.** Run `npx vitest run tests/auth/users.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): user store with scrypt passwords and one-time invites`.

### Task 2: Sessions, auth routes, and the session requirement on the API

**Files:**
- Create: `server/auth/sessions.ts`, `server/auth/routes.ts`, `tests/helpers/session.ts`
- Modify:
  - `server/app.ts`: `AppDeps` gains `users: UserStore`, the auth routes are mounted, and the session middleware runs
    after the local-only one
  - `server/index.ts`: open the `UserStore` at `paths.users`
  - existing tests that call `app.request` on `/api/*`: `tests/api.test.ts`, `tests/review-fixes.test.ts`,
    `tests/pr1-review-fixes.test.ts`, `tests/pr1-review2-fixes.test.ts`
- Test: `tests/auth/routes.test.ts`

**Interfaces:**
- Consumes: Task 1's `UserStore` and `User`.
- Produces:
  - `class Sessions` with `create(user: User): string`, `get(token: string): { userId: string } | undefined` (expired
    means undefined), `endFor(userId: string): void`, and `end(token: string): void`
  - Hono context variable `c.get("user"): User`
  - Routes:
    - `GET /api/auth/state` → `{ setupNeeded: boolean; user: PublicUser | null }`
    - `POST /api/auth/setup {username,password}`, which only works while `count() === 0` and sets the cookie
    - `POST /api/auth/login {username,password}` → `{user}` and the cookie
    - `POST /api/auth/logout`
    - `POST /api/auth/accept-invite {token,password}` → `{user}` and the cookie
    - `POST /api/auth/password {oldPassword,newPassword}`
  - Test helper `signIn(app, users, role?: Role): Promise<string>`, which creates the user as needed and returns the
    `cookie` header value

- [ ] **Step 1: Write the failing tests** in `tests/auth/routes.test.ts`, using `app.request`.
  - On first run, `GET /api/auth/state` gives `setupNeeded: true`.
  - `POST /api/auth/setup` returns `set-cookie` matching `/^mc_session=[0-9a-f]{64}; .*HttpOnly.*SameSite=Strict/i`.
    A second setup returns 400.
  - Login with an unknown user and with a wrong password: both return 401 with the same body,
    `{"error":"invalid username or password"}`.
  - With no cookie, `GET /api/status/brevo` returns 401 `{"error":"sign in first"}`. With the cookie, it returns 200.
  - Logout ends the session, and the same cookie then gets 401.
  - A session older than 12 hours (fake clock) gets 401.
- [ ] **Step 2: Run the tests to watch them fail.** Run `npx vitest run tests/auth/routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Every `/api/*` route needs a session except `/api/auth/state`, `/api/auth/setup`,
  `/api/auth/login` and `/api/auth/accept-invite`. Parse the cookie from the `cookie` header. Look up the user with
  `users.get`, and treat an inactive user as having no session.
- [ ] **Step 4: Update the existing API tests** to send `cookie: await signIn(app, users, "admin")`, with no other
  change. Run `npm test`. Expected: every test passes, including the existing ones.
- [ ] **Step 5: Commit** `feat(auth): sessions, login routes, every API route needs a signed-in user`.

### Task 3: Permission table, chat ownership, and delete/send for admins only

**Files:**
- Create: `server/auth/permissions.ts`
- Modify: `server/app.ts` (role middleware, chat owner checks), `server/agent/loop.ts` (`AgentDeps.allowed`)
- Test: `tests/auth/permissions.test.ts`, `tests/agent/loop.test.ts`

**Interfaces:**
- Produces:
  - `type Access = "public" | "any" | "admin"`
  - `routeAccess(method: string, path: string): Access`, which returns `admin` for anything not listed
  - `ROUTES: { method: string; path: string; access: Access }[]` (paths use `:param`)
  - `AgentDeps.allowed?: (action: Action, method: string) => string | null`. When it returns a string, the loop returns
    that string as the tool error, and nothing runs or asks for approval.
  - Chat entries in `app.ts` gain `ownerId`.
- The table follows the spec:

  | Access | Routes |
  |---|---|
  | `public` | `GET /api/auth/state`, `POST /api/auth/setup`, `POST /api/auth/login`, `POST /api/auth/accept-invite` |
  | `any` | `POST /api/auth/logout`, `POST /api/auth/password`, `GET /api/workspace`, `GET /api/dashboard`, `GET /api/status/:product`, `GET /api/catalog/:product`, `GET /api/captures/:product/:id`, `GET /api/replays/:product/:runId`, `POST /api/chats`, `POST /api/chats/:id/messages`, `POST /api/chats/:id/approvals/:toolId` |
  | `admin` | `POST /api/probe`, `POST /api/connect/apikey`, `POST /api/connect/login/start`, `POST /api/connect/login/finish`, `POST /api/connect/login/cancel`, `POST /api/connect/forget`, `POST /api/discovery`, `GET /api/discovery/:jobId/events`, `POST /api/discovery/:jobId/cancel`, `POST /api/explore`, `POST /api/record/start`, `POST /api/record/stop`, `GET /api/users`, `POST /api/users/invite`, `POST /api/users/:id/reinvite`, `POST /api/users/:id/active` |

- [ ] **Step 1: Write the failing tests.**
  - In `tests/auth/permissions.test.ts`, the test `every route answers by its access`:
    - The app's real routes are listed through Hono's `app.routes`, and that list must equal the `/api` set in
      `ROUTES`. A route added without an entry fails.
    - For each route there are three calls: no cookie → 401 unless `public`; an agent cookie → 403 `admins only` when
      `admin`; an admin cookie → anything but 401 or 403.
  - A test `an agent cannot use another user's chat`: agent A creates a chat. Agent B posts a message and posts an
    approval, and both return 403 `not your chat`. An admin posting to agent A's chat also gets 403.
  - In `tests/agent/loop.test.ts`, a test `allowed() refuses before approval`:
    - With `allowed` returning `this action needs an admin` for the verb `delete`, the scripted client's
      `run_action` on a delete action gives a tool error with that text.
    - `approve` is never called, and `exec` is never called.
- [ ] **Step 2: Run the tests to watch them fail.** Run
  `npx vitest run tests/auth/permissions.test.ts tests/agent/loop.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - The role middleware uses `routeAccess`.
  - In `app.ts`, `allowed` is
    `user.role === "admin" || !(["delete","send"].includes(a.verb) || method === "DELETE") ? null : "this action needs an admin: ask an admin to run it"`.
    The method comes from `pickBinding`, the same way the loop picks it.
- [ ] **Step 4: Run** `npm test`. Expected: every test passes.
- [ ] **Step 5: Commit** `feat(auth): route permission table, chat ownership, delete and send for admins`.

### Task 4: Users admin API

**Files:**
- Modify: `server/auth/routes.ts`
- Test: `tests/auth/users-api.test.ts`

**Interfaces:**
- Consumes: Task 1's `UserStore`, Task 2's `Sessions.endFor`.
- Produces:
  - `GET /api/users` → `{ users: PublicUser[] }`
  - `POST /api/users/invite {username, role}` → `{ user: PublicUser, inviteUrl: string }`, where `inviteUrl` is
    `/invite#<token>` (in the fragment, so the token is never sent to the server in logs)
  - `POST /api/users/:id/reinvite` → `{ inviteUrl }`
  - `POST /api/users/:id/active {active: boolean}`

- [ ] **Step 1: Write the failing tests:**
  - An admin invites `ana` as agent. The invite URL's token accepted through `/api/auth/accept-invite` signs her in as
    an agent.
  - `deactivating a user ends their open sessions`: ana's cookie works, the admin sets her inactive, and her next call
    returns 401.
  - `the last active admin cannot be deactivated`: the only admin deactivating themselves gets 400
    `cannot remove the last admin`. With two admins, it works.
  - `reinvite replaces the old link`: the old token returns 400 `invite is invalid or expired`, and the new one works.
  - `a deactivated user's invite does not work`: 400 `invite is invalid or expired`.
- [ ] **Step 2: Run the tests to watch them fail.** Run `npx vitest run tests/auth/users-api.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the routes,** then run the tests. Expected: PASS.
- [ ] **Step 4: Commit** `feat(auth): admins invite, re-invite and deactivate users`.

### Task 5: Workspace product, activity log and the dashboard API

**Files:**
- Create: `server/activity.ts`, `server/workspace.ts`
- Modify: `server/app.ts` (Detect saves the workspace; the chat's `emit` wrapper records activity)
- Test: `tests/activity.test.ts`

**Interfaces:**
- Produces:
  - `type ActivityEntry = { at: string; userId: string; username: string; chatId: string; actionId: string; actionName: string; binding?: "public" | "private"; ok: boolean; runId?: string; verified: boolean }`
  - `class ActivityLog` with `static open(file): Promise<ActivityLog>`, `append(e: ActivityEntry): Promise<void>`,
    `markVerified(runId: string): Promise<void>` and `list(filter?: { userId?: string }): ActivityEntry[]` (newest
    first)
  - `getWorkspace(file): { product: string; productUrl: string } | null` and
    `setWorkspace(file, w): Promise<void>`
  - `GET /api/workspace` → `{ product, productUrl } | { product: null }`
  - `GET /api/dashboard` → `{ status: Status | null; catalog: { public: number; private: number; both: number } | null; activity: { total: number; verified: number; failed: number; recent: ActivityEntry[] }; users?: { total: number; agents: number; pendingInvites: number } }`
    - `recent` holds the last 10 entries.
    - `users` appears for admins only, and an agent's `activity` covers only their own entries.
- An entry is written on the chat's `tool_result` for a `run_action` call. `actionId` and `binding` come from the
  matching `tool_call` input (`action_id`, `binding`), and `actionName` comes from the catalog. `verified` events call
  `markVerified(writeRunId)`.
- No params and no results go into the log, only the action, outcome and run id. This keeps account data out of it.

- [ ] **Step 1: Write the failing tests:**
  - `a chat's run_action becomes an activity entry, and verified marks it`, using a scripted LLM client the way
    `tests/agent/loop.test.ts` does
  - `an agent's dashboard shows only their activity; an admin's shows everyone's plus users`
  - `the activity file holds no params`: a run with params `{email:"mc-test-a@example.com"}`, and the file text does
    not contain `mc-test-a`
  - `Detect saves the workspace, and /api/workspace returns it to an agent`
- [ ] **Step 2: Run the tests to watch them fail.** Run `npx vitest run tests/activity.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it,** then run `npm test`. Expected: every test passes.
- [ ] **Step 4: Commit** `feat: activity log, team workspace and dashboard API`.

### Task 6: Web: sign-in, setup, invite, and role-based navigation

**Files:**
- Create: `web/src/pages/Login.tsx` (login, plus first-run setup when `setupNeeded`), `web/src/pages/AcceptInvite.tsx`
- Modify:
  - `web/src/api.ts`: auth calls; any 401 dispatches `window.dispatchEvent(new Event("unauthenticated"))`
  - `web/src/App.tsx`: auth gate and tabs
  - `web/src/styles.css`
- Test: `tests/web/nav.test.ts`, with the pure logic only

**Interfaces:**
- Produces `tabsFor(role: Role): Tab[]` in `web/src/nav.ts`:
  - `agent` → `["chat","dashboard"]`
  - `admin` → `["chat","dashboard","admin:connect","admin:catalog","admin:users"]`
- The default tab is `chat`. The product comes from `GET /api/workspace`, which replaces `localStorage` as the source.
  Connect still lets an admin change it.

- [ ] **Step 1: Write the failing test** `tabsFor` in `tests/web/nav.test.ts`, checking exactly the two arrays above.
  Run `npx vitest run tests/web/nav.test.ts`. Expected: FAIL.
- [ ] **Step 2: Implement `web/src/nav.ts`, then the pages.**
  - `App` calls `/api/auth/state` on load. The `/invite` path with `#token` shows `AcceptInvite`. With no user it shows
    `Login`. On the `unauthenticated` event it goes back to `Login`.
  - Header: `Chat · Dashboard · Admin (Connect · Catalog · Users)`, plus `<username> (<role>) · Sign out`.
  - An agent's chat shows the server's "needs an admin" message as it does any tool error.
- [ ] **Step 3: Run** `npx vitest run tests/web/nav.test.ts && npm run typecheck && npm run build`. Expected: PASS and
  clean.
- [ ] **Step 4: Commit** `feat(web): sign-in, first-run setup, invites, role-based navigation`.

### Task 7: Web: Dashboard and Users pages

**Files:**
- Create: `web/src/pages/Dashboard.tsx`, `web/src/pages/Users.tsx`
- Modify: `web/src/App.tsx`, `web/src/api.ts`, `web/src/styles.css`

**Interfaces:**
- Consumes: Task 5's `GET /api/dashboard`, Task 4's users routes.

- [ ] **Step 1: Dashboard.**
  - Cards for connection (API key, web session, Claude), catalog counts, and activity (total, verified, failed).
  - A "Recent actions" table showing time, user (admins only), action, binding, ✓ verified or ✗ failed, with the run
    linking to the existing replay view.
  - An empty state: "No actions yet. Ask the agent in Chat."
- [ ] **Step 2: Users (admins only).**
  - A table with username, role, active and pending invite.
  - An "Invite" form (username and role) that shows the invite link once, with a Copy button.
  - Per user: "New link" and "Deactivate" or "Activate".
- [ ] **Step 3: Run** `npm run typecheck && npm run build`. Expected: clean.
- [ ] **Step 4: Walk through it in the browser**, on a fresh `data/` copy (`APP_ROOT` pointed at a temp dir with the
  catalog copied):
  1. Set up the admin.
  2. Invite `ana`.
  3. Open the invite in a private window and set her password.
  4. As ana, see only Chat and Dashboard. Ask for a delete and see "needs an admin".
  5. As admin, see ana's activity.
  6. Deactivate ana, and see her window go back to login.

  Save 3 screenshots for the README.
- [ ] **Step 5: Commit** `feat(web): dashboard and user management`.

### Task 8: Docs

**Files:** `README.md` (a short "Users and roles" section with the permission table and the first-run setup),
`NOTES.md` (facts only).

- [ ] **Step 1: Add "Users and roles" to `README.md`:** the spec's permission table, the first-run steps, where the
  data lives (`data/users.json`, `data/activity.jsonl`), and that sessions end on restart.
  - The user's own README rewrite is in `stash@{0}`. Add only the new section, so their merge later has one more
    section to place.
- [ ] **Step 2: Run** `npm test && npm run typecheck && npm run check:secrets && (cd python && uv run pytest -q)`.
  Expected: all pass.
- [ ] **Step 3: Commit** `docs: users, roles and permissions`.
