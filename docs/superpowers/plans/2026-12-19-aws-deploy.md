# AWS Deploy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One public HTTPS link where a reviewer signs in and uses the agent, served from one EC2 instance in the user's AWS account.

**Architecture:** Tasks 1–5 harden the app for a public host (allowed hosts, Secure cookie, setup token, login rate limit, session and replay access, `.env` key fingerprint), each behind env vars so local runs stay as they are. Task 6 adds a Caddy front (TLS, `/novnc/` behind the admin session) as a compose override. Task 7 adds a CloudFormation stack and a TypeScript deploy script that ships a `git archive` bundle through S3 and secrets through SSM. Task 8 deploys it with the user.

**Tech Stack:** TypeScript ESM, Hono, Vitest, Docker Compose v2, Caddy 2, AWS CloudFormation, EC2, S3, SSM Parameter Store, AWS CLI v2.

**Spec:** `docs/superpowers/specs/2026-12-19-aws-deploy-design.md`

## Global Constraints

- Every new behaviour is off unless its env var is set: with `ALLOWED_HOSTS`, `COOKIE_SECURE`, `SETUP_TOKEN` and `TRUST_PROXY` all empty, every existing test passes unchanged.
- Env var names, exactly: `ALLOWED_HOSTS` (comma list of hostnames, no port), `COOKIE_SECURE` (`1` = on), `SETUP_TOKEN`, `TRUST_PROXY` (`1` = on), `SITE_HOST`.
- Rate limit: 10 failures per 15 minutes, per `user:<lowercased username>` and per `ip:<client ip>`; HTTP 429 with `{ "error": "too many attempts: try again in N minutes" }`.
- Never log, print or commit a secret value (API keys, `APP_SECRET`, `SETUP_TOKEN`, passwords). The deploy script reads `.env` and writes SSM without echoing values.
- SSM parameter path prefix: `/monarch-agent-catalog/`. Stack name: `monarch-agent-catalog`. Default region `us-east-1` (override with `AWS_REGION`).
- `ROUTES` stays the single source of route access, and `tests/auth/permissions.test.ts`'s literal `EXPECTED` table is updated with every route change.
- Inbound traffic to the instance: TCP 80 and 443 only. No port 22, no SSH key pair. IMDSv2 required.
- Code, comments, commit messages and repo docs in English. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never push, merge, or create AWS resources without the user's explicit yes in chat (Task 8 asks).
- `npm test`, `npm run typecheck` and `npm run check:secrets` pass at the end of every task.

## Review Focus

1. A request whose Host is the public host but whose Origin is `http://<host>` (plain HTTP) or another site: must get 403, not pass because the host matched. (Task 1 test `origin must be https for a public host`.)
2. A spoofed `X-Forwarded-For` when `TRUST_PROXY` is unset: must not change the rate-limit key, so an attacker cannot reset their IP bucket by sending a new header. (Task 3 test `ignores X-Forwarded-For unless TRUST_PROXY=1`.)
3. The Forget button on Connect followed by a server restart with `PRODUCT_API_KEY` still in the environment: the key must stay forgotten. (Task 5 test `Forget survives a restart`.)
4. `/novnc/` reached without a session, or with an agent's session: must be refused before Caddy proxies to websockify. (Task 4 test for `GET /api/auth/admin-check`; Task 8 curl check.)
5. An update re-run on a live instance: users, vault, activity and the catalog's captures must survive, because they live in `/opt/monarch/state`. (Task 7 `host-install.sh` keeps state; Task 8 runs an update and checks a user still signs in.)

---

### Task 1: Public hosts and Secure cookie

**Files:**
- Modify: `server/config.ts` (add two functions)
- Modify: `server/app.ts:63-93` (Host and Origin checks)
- Modify: `server/auth/routes.ts:37` (cookie options in `startSession`)
- Test: `tests/deploy/public-host.test.ts`

**Interfaces:**
- Produces: `allowedHosts(env?: NodeJS.ProcessEnv): string[]` (lowercased, trimmed, empty entries dropped) and `cookieSecure(env?: NodeJS.ProcessEnv): boolean` in `server/config.ts`. Both read `process.env` at call time, not at import.

- [ ] **Step 1: Write the failing tests** in `tests/deploy/public-host.test.ts`, building the app the way `tests/api.test.ts` does and setting `process.env` per test (restore it in `afterEach`):
  - `accepts a public host from ALLOWED_HOSTS`: `ALLOWED_HOSTS="1-2-3-4.sslip.io"`, `GET http://1-2-3-4.sslip.io/api/auth/state` with `host: 1-2-3-4.sslip.io` → 200.
  - `still refuses an unlisted host`: same env, `host: evil.example.com` → 403 `{ error: "forbidden host" }`.
  - `origin must be https for a public host`: host allowed; `origin: http://1-2-3-4.sslip.io` → 403 `forbidden origin`; `origin: https://evil.example.com` → 403; `origin: https://1-2-3-4.sslip.io` → 200.
  - `local-only when ALLOWED_HOSTS is empty`: `host: 1-2-3-4.sslip.io` → 403.
  - `Secure cookie when COOKIE_SECURE=1`: log in (use `signIn`-style request) and assert the `set-cookie` header matches `/;\s*Secure/i`; with `COOKIE_SECURE` unset it does not.

- [ ] **Step 2: Run to see them fail**

Run: `npx vitest run tests/deploy/public-host.test.ts`
Expected: the allowed-host, https-origin and Secure tests FAIL; `still refuses` and `local-only` pass.

- [ ] **Step 3: Implement.** In the `/api/*` middleware, a host passes if it is in `LOCAL_HOSTS` or in `allowedHosts()`. An Origin passes if its hostname is local (any scheme, as today) or it is exactly `https://<allowed host>` (no port). `startSession` adds `secure: cookieSecure()`. `.env.example` gets the four new vars, commented, under a `# Public deploy (see README "Run on AWS")` heading, all empty.

- [ ] **Step 4: Run the task tests and the suite**

Run: `npx vitest run tests/deploy/public-host.test.ts && npm test && npm run typecheck`
Expected: all PASS.

- [ ] **Step 5: Commit** — `feat(deploy): accept ALLOWED_HOSTS and mark the session cookie Secure`

### Task 2: First-run setup token

**Files:**
- Modify: `server/auth/routes.ts` (`/api/auth/state`, `/api/auth/setup`)
- Modify: `web/src/api.ts` (`setup` takes an optional token; `AuthState` gains the flag)
- Modify: `web/src/pages/Login.tsx`, `web/src/App.tsx` (pass the flag down)
- Test: `tests/deploy/setup-token.test.ts`

**Interfaces:**
- Consumes: `allowedHosts()` from Task 1.
- Produces: `GET /api/auth/state` returns `{ setupNeeded: boolean, setupTokenRequired: boolean, user }`. `POST /api/auth/setup` body `{ username, password, setupToken? }`. `api.setup(username, password, setupToken?)`.

- [ ] **Step 1: Write the failing tests:**
  - `setup needs the token when SETUP_TOKEN is set`: `SETUP_TOKEN="t0k3n-test-value"`; setup without `setupToken` → 403 `{ error: "setup token required" }`; wrong token → 403 `{ error: "wrong setup token" }`; right token → 200 and a session cookie; `users.count()` is 1 only after the right one.
  - `state reports setupTokenRequired`: with `SETUP_TOKEN` set → `setupTokenRequired: true`; unset → `false`.
  - `a public host without SETUP_TOKEN refuses setup`: `ALLOWED_HOSTS` set, `SETUP_TOKEN` unset → 403 `{ error: "set SETUP_TOKEN on the server to create the first admin" }`, and state shows `setupTokenRequired: true`.
  - `local setup without a token still works`: both unset → 200 (today's behaviour).

- [ ] **Step 2: Run to see them fail** — `npx vitest run tests/deploy/setup-token.test.ts` → the token tests FAIL.

- [ ] **Step 3: Implement.** Compare with `timingSafeEqual` on the sha256 of both strings. The setup form shows a "Setup token" password field when `setupTokenRequired` is true, with the hint "Printed by the deploy script into a file on your machine: see README, Run on AWS."

- [ ] **Step 4: Run** — `npx vitest run tests/deploy/setup-token.test.ts && npm test && npm run typecheck && npm run build` → all PASS.

- [ ] **Step 5: Commit** — `feat(deploy): require SETUP_TOKEN for the first admin on a public host`

### Task 3: Rate limit on sign-in routes

**Files:**
- Create: `server/auth/rateLimit.ts`
- Modify: `server/auth/routes.ts` (login, setup, accept-invite)
- Test: `tests/deploy/rate-limit.test.ts`

**Interfaces:**
- Produces: `class AttemptLimiter { constructor(opts?: { max?: number; windowMs?: number; now?: () => number }); retryInMs(keys: string[]): number; fail(keys: string[]): void; reset(keys: string[]): void }` — `retryInMs` returns 0 when every key is under `max` failures in the last `windowMs`, else the ms until the oldest counted failure of the worst key expires. Defaults `max: 10`, `windowMs: 15 * 60_000`. Also `clientIp(c: Context, env?: NodeJS.ProcessEnv): string` — the first `X-Forwarded-For` entry when `TRUST_PROXY=1`, else `"direct"`.

- [ ] **Step 1: Write the failing tests:**
  - Unit, with an injected clock: 10 `fail(["user:ana"])` → `retryInMs` > 0; advance 15 minutes → 0; `reset` clears.
  - `login returns 429 after 10 failures`: 10 wrong-password logins for `test-agent`, the 11th (even with the right password) → 429 with body matching `/^too many attempts: try again in \d+ minutes$/`.
  - `a success resets the user bucket`: 9 failures, 1 success, 9 failures → still 401, not 429.
  - `ignores X-Forwarded-For unless TRUST_PROXY=1`: with `TRUST_PROXY` unset, 10 failures for 10 different usernames each with a different `x-forwarded-for` → the 11th request (new username) is 429, because they all share `ip:direct`. With `TRUST_PROXY=1`, the same sequence → 401.
  - `accept-invite and setup are limited too`: 10 bad invite tokens → 429 on the 11th.

- [ ] **Step 2: Run to see them fail** — `npx vitest run tests/deploy/rate-limit.test.ts` → FAIL (module missing).

- [ ] **Step 3: Implement.** One limiter instance per `authRoutes` call (so tests stay isolated). Keys: `user:<lowercased username>` (login, setup) and `ip:<clientIp>` (all three). Count a failure on 401/400/403 answers from these routes; reset the user key on success. Check `retryInMs` before verifying the password, so a blocked caller learns nothing.

- [ ] **Step 4: Run** — `npx vitest run tests/deploy/rate-limit.test.ts && npm test && npm run typecheck` → PASS.

- [ ] **Step 5: Commit** — `feat(auth): rate-limit sign-in, setup and invite acceptance`

### Task 4: Session and evidence access

**Files:**
- Modify: `server/auth/sessions.ts` (`endFor` gains `exceptToken?: string`)
- Modify: `server/auth/routes.ts` (`/api/auth/password`; new `GET /api/auth/admin-check`)
- Modify: `server/auth/permissions.ts` (`ROUTES`)
- Modify: `server/activity.ts` (owner lookup), `server/app.ts:245-248` (replay check)
- Modify: `tests/auth/permissions.test.ts` (`EXPECTED`)
- Test: `tests/deploy/access.test.ts`

**Interfaces:**
- Produces: `Sessions.endFor(userId: string, exceptToken?: string): void`; `ActivityLog.ownerOfRun(runId: string): string | undefined` (the `userId` of the first entry with that `runId`); `GET /api/auth/admin-check` → 204 for an admin session, 401 without a session, 403 for an agent (route access `admin`; Task 6's Caddy `forward_auth` relies on these codes).

- [ ] **Step 1: Write the failing tests:**
  - `changing the password ends the other sessions`: sign the same user in twice (cookies A and B); change the password with A → `GET /api/workspace` with B is 401, with A is 200.
  - `captures are admin-only`: agent `GET /api/captures/brevo/x` → 403; admin → 404 (not found, but allowed).
  - `an agent reads only their own replays`: seed the activity log with an entry `{ runId: "run-own", userId: <agent id> }` and one `{ runId: "run-other", userId: <admin id> }`; with a stored replay for both, agent gets 200 for `run-own` and 403 `{ error: "not your run" }` for `run-other`; admin gets 200 for both.
  - `admin-check`: no cookie → 401; agent → 403; admin → 204 with an empty body.
  - `EXPECTED` in `tests/auth/permissions.test.ts`: `GET /api/captures/:product/:id` moves to admin; `GET /api/auth/admin-check` is added as admin; replays stay `any`.

- [ ] **Step 2: Run to see them fail** — `npx vitest run tests/deploy/access.test.ts tests/auth/permissions.test.ts` → FAIL.

- [ ] **Step 3: Implement.** The replay route checks `role === "admin" || deps.activity.ownerOfRun(runId) === user.id` before loading the file. The Catalog page's capture buttons are already admin-only (the Catalog tab is admin-only); no UI change.

- [ ] **Step 4: Run** — `npx vitest run tests/deploy/access.test.ts tests/auth && npm test && npm run typecheck` → PASS.

- [ ] **Step 5: Commit** — `fix(auth): end other sessions on password change; scope captures and replays`

### Task 5: `.env` key fingerprint

**Files:**
- Modify: `server/connect/session.ts` (`refs`), `server/bootstrap.ts`
- Test: `tests/bootstrap.test.ts` (add cases)

**Interfaces:**
- Produces: `refs.envApiKeyFingerprint(p: string): string` = `` `${p}:envApiKeyFingerprint` `` (not under `sessionPrefix`, so forgetting the web session leaves it). `BootstrapResult.apiKey` gains `"skipped"`.

- [ ] **Step 1: Write the failing tests** in `tests/bootstrap.test.ts`:
  - `Forget survives a restart`: bootstrap with key K → `"saved"`; `vault.delete(refs.apiKey("brevo"))` (what Forget does); bootstrap again with K → `"skipped"`, and `vault.get(refs.apiKey("brevo"))` is undefined.
  - `a new key in .env is applied`: after the above, bootstrap with K2 → `"saved"` and the vault holds K2.
  - `the fingerprint is a hash, not the key`: `vault.get(refs.envApiKeyFingerprint("brevo"))` is 64 hex chars and is not K.
  - The existing `"unchanged"` case still holds when the vault holds K.

- [ ] **Step 2: Run** — `npx vitest run tests/bootstrap.test.ts` → the new cases FAIL.

- [ ] **Step 3: Implement.** After a successful save, store sha256(key) hex at the fingerprint ref. Before saving: vault key equals K → `"unchanged"`; else fingerprint equals sha256(K) → `"skipped"` with the log line "PRODUCT_API_KEY in .env was applied before and then forgotten on the Connect page: not re-applied. Change the key in .env to apply a new one."; else validate and save as today. A rejected key does not store a fingerprint.

- [ ] **Step 4: Run** — `npx vitest run tests/bootstrap.test.ts && npm test && npm run typecheck && npm run check:secrets` → PASS.

- [ ] **Step 5: Commit** — `fix(bootstrap): keep a forgotten API key forgotten across restarts`

### Task 6: Caddy front and the public compose override

**Files:**
- Create: `deploy/Caddyfile`, `deploy/compose.aws.yaml`
- Test: `tests/deploy/files.test.ts`

**Interfaces:**
- Consumes: `GET /api/auth/admin-check` (Task 4); env `SITE_HOST`.
- Produces: `docker compose -f compose.yaml -f deploy/compose.aws.yaml up -d --build` run from the code directory serves `https://$SITE_HOST`. Host paths `STATE_DIR` (default `/opt/monarch/state`) holds `data/` and `catalog/`.

- [ ] **Step 1: Write the failing test** `tests/deploy/files.test.ts` that reads the two files as text and parses the YAML with `yaml`:
  - the override's `app` service publishes no ports (`ports: !reset []`), sets `BIND_HOST=0.0.0.0`, `ALLOWED_HOSTS=${SITE_HOST}`, `COOKIE_SECURE=1`, `TRUST_PROXY=1`, and `VIEWER_URL=https://${SITE_HOST}/novnc/vnc.html?path=novnc/websockify&autoconnect=1&resize=scale` (the entrypoint appends `&password=`), and binds `${STATE_DIR:-/opt/monarch/state}/data` → `/app/data` and `.../catalog` → `/app/catalog` (the override must replace the base `volumes` with `!override`, not add to them);
  - a `caddy` service using `caddy:2.10` (pinned minor), ports `${HTTP_PORT:-80}:80` and `${HTTPS_PORT:-443}:443`, a named volume for `/data`, env `SITE_HOST`, `restart: unless-stopped` on both services;
  - the Caddyfile has a `{$SITE_HOST}` site, a `handle_path /novnc/*` block whose `forward_auth app:5174` uses `uri /api/auth/admin-check` and then `reverse_proxy app:6080`, and a final `reverse_proxy app:5174`.

- [ ] **Step 2: Run** — `npx vitest run tests/deploy/files.test.ts` → FAIL (files missing).

- [ ] **Step 3: Write the two files.** Caddy keeps the original Host header when proxying, so the app's Host check sees `SITE_HOST`. Header block: `Strict-Transport-Security "max-age=31536000"`, `X-Content-Type-Options nosniff`, `Referrer-Policy no-referrer`.

- [ ] **Step 4: Run** — `npx vitest run tests/deploy/files.test.ts && npm test` → PASS. If `docker compose version` works on this machine, also run `SITE_HOST=localhost docker compose -f compose.yaml -f deploy/compose.aws.yaml config >/dev/null` → exit 0; otherwise this check runs on the instance in Task 8 (ledger it).

- [ ] **Step 5: Commit** — `feat(deploy): Caddy front with TLS and admin-only noVNC`

### Task 7: CloudFormation stack and deploy script

**Files:**
- Create: `deploy/aws/stack.yaml`, `deploy/aws/host-install.sh`, `scripts/aws/deploy.ts`
- Modify: `package.json` (scripts), `README.md` ("Run on AWS" section only), `NOTES.md` (one facts-only entry)
- Test: `tests/deploy/aws-script.test.ts`

**Interfaces:**
- Consumes: Task 6's override and `STATE_DIR`.
- Produces (pure, exported from `scripts/aws/deploy.ts`, tested): `siteHostFor(ip: string): string` (`"3.91.2.10"` → `"3-91-2-10.sslip.io"`); `ssmParamsFromEnv(envText: string): { name: string; value: string; secure: boolean }[]`; `bundleKey(sha: string): string` (`` `bundles/${sha}.tar.gz` ``). CLI: `npm run deploy:aws -- up | update | down | status`.

- [ ] **Step 1: Write the failing tests** for the pure functions:
  - `siteHostFor` as above; rejects a non-IPv4 string with an Error.
  - `ssmParamsFromEnv` uploads only this allow-list: `ANTHROPIC_API_KEY`, `MODEL`, `TEST_EMAIL`, `PRODUCT_URL`, `PRODUCT_API_KEY` — names prefixed `/monarch-agent-catalog/`; `ANTHROPIC_API_KEY` and `PRODUCT_API_KEY` and `TEST_EMAIL` are `secure: true`; empty values are skipped; `APP_SECRET`, `CLAUDE_PROVIDER`, `AWS_REGION` and unknown keys are never returned; a missing or empty `ANTHROPIC_API_KEY` throws `"ANTHROPIC_API_KEY is empty in .env: the server cannot use an ant auth login profile"`.
  - `bundleKey("abc123")` → `"bundles/abc123.tar.gz"`.

- [ ] **Step 2: Run** — `npx vitest run tests/deploy/aws-script.test.ts` → FAIL.

- [ ] **Step 3: Implement the stack.** Parameters: `AmiId` (type `AWS::SSM::Parameter::Value<AWS::EC2::Image::Id>`, default `/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id`), `InstanceType` (default `t3.medium`), `BucketName`, `BundleKey`. Resources: security group (80, 443 from `0.0.0.0/0`), instance role with `AmazonSSMManagedInstanceCore` plus `s3:GetObject` on `arn:aws:s3:::${BucketName}/bundles/*` and `ssm:GetParametersByPath` on the `/monarch-agent-catalog/` path; instance profile; `AWS::EC2::EIP` (no InstanceId) plus `AWS::EC2::EIPAssociation`; the instance (30 GB gp3 root, `HttpTokens: required`) whose UserData (`Fn::Sub` with `${ElasticIp}` from `!Ref` of the EIP) installs `docker.io docker-compose-v2` and the `aws-cli` snap, then downloads the bundle, unpacks it to a temp dir and runs its `deploy/aws/host-install.sh "${BucketName}" "${BundleKey}" "${AWS::Region}" "<site host>"`. Outputs: `Url`, `ElasticIp`, `InstanceId`.

- [ ] **Step 4: Implement `host-install.sh`** (idempotent, `set -euo pipefail`): download and unpack the bundle into `/opt/monarch/app` (replacing the old code); create `/opt/monarch/state/{data,catalog}` owned by 1000:1000, seeding `catalog/` from the bundle only when it is empty; write `/opt/monarch/app/.env` (mode 600) from `aws ssm get-parameters-by-path --with-decryption` plus `SITE_HOST`; generate `APP_SECRET` and keep it in `/opt/monarch/state/app-secret` (mode 600, created once, never overwritten); run `docker compose -f compose.yaml -f deploy/compose.aws.yaml up -d --build` with `UID=1000 GID=1000`. `SETUP_TOKEN` also comes from SSM.

- [ ] **Step 5: Implement `scripts/aws/deploy.ts`.** `up`: check `aws sts get-caller-identity`; refuse when `git status --porcelain` shows changes outside `catalog/` (print the files); create the bucket `monarch-agent-catalog-<account>-<region>` if missing (block public access, default SSE); `git archive --format=tar.gz HEAD` → `bundleKey(sha)`; write SSM params from `ssmParamsFromEnv` with `--overwrite`, passing values through stdin or a temp file (mode 600, deleted after), never argv; create `SETUP_TOKEN` once (32 random bytes hex) and write it to `~/.config/monarch-agent-catalog/setup-token` (mode 600), printing only the file path; `aws cloudformation deploy --capabilities CAPABILITY_IAM`; print `Url` and `ElasticIp` and remind to authorise the IP in Brevo. `update`: new bundle, then `aws ssm send-command` (`AWS-RunShellScript`) running `host-install.sh` with the new key, and wait for it. `down`: delete the stack, the bundles and the SSM params (ask "type the stack name to confirm"). `status`: stack outputs plus `curl -s https://<host>/api/auth/state`. npm scripts: `"deploy:aws": "tsx scripts/aws/deploy.ts"`.

- [ ] **Step 6: Docs.** Replace README "Run on AWS" with: what gets created (with the daily cost from the spec), prerequisites (AWS CLI v2, `aws configure` or SSO, `ANTHROPIC_API_KEY` in `.env`), `npm run deploy:aws -- up`, where the setup token file is, the Brevo IP step, the Brevo password sign-in through `/novnc/`, `update`, `down`. Replace the paragraph "A hosted, multi-user version is out of scope on purpose…" with what the deploy now does and what it still does not (one instance; sessions in memory, so a restart signs everyone out; every user acts on the one connected Brevo account). Keep the Bedrock note as a short alternative. NOTES.md: a facts-only "Deploy" entry.

- [ ] **Step 7: Run** — `npx vitest run tests/deploy && npm test && npm run typecheck && bash -n deploy/aws/host-install.sh && npm run check:secrets` → PASS. If `aws` is configured: `aws cloudformation validate-template --template-body file://deploy/aws/stack.yaml` → prints the parameters, no error.

- [ ] **Step 8: Commit** — `feat(deploy): CloudFormation stack and deploy script for one EC2 instance`

### Task 8: Deploy and smoke test (with the user)

No code unless a check fails (then fix with a test first, and commit).

- [ ] **Step 1: User prerequisites.** Ask the user to install AWS CLI v2 and run `aws configure` (or `aws configure sso`) themselves, then confirm `aws sts get-caller-identity` works. Confirm the evidence commit (catalog) is in `HEAD`, because only `HEAD` is deployed.
- [ ] **Step 2: Ask for the go-ahead** in chat, naming the stack, the region and the cost (about US$1.20 a day plus Claude usage). Wait for a yes.
- [ ] **Step 3: Run** `npm run deploy:aws -- up`. Expected: stack `CREATE_COMPLETE`, a `Url` like `https://3-91-2-10.sslip.io`.
- [ ] **Step 4: Checks** (wait for the first boot, up to about 10 minutes):
  - `curl -sI http://<host>/` → 308 to https.
  - `curl -s https://<host>/api/auth/state` → `{"setupNeeded":true,"setupTokenRequired":true,"user":null}`.
  - `curl -s -o /dev/null -w '%{http_code}' https://<host>/novnc/vnc.html` → 401.
  - `curl -s -o /dev/null -w '%{http_code}' -H 'Host: evil.example.com' https://<ip>/api/auth/state -k` → not 200.
- [ ] **Step 5: User steps:** read the token file, create the admin, authorise the Elastic IP in Brevo, sign in to Brevo in the `/novnc/` browser from Connect.
- [ ] **Step 6: The proof on the deployed instance:** a fresh chat runs a private action with verification; an agent user's delete is blocked; the dashboard shows both.
- [ ] **Step 7: Update check:** `npm run deploy:aws -- update` with no code change → the admin still signs in and the catalog is intact.
- [ ] **Step 8: Ledger** the URL (not the token), the checks and their output. Tell the user how to tear down: `npm run deploy:aws -- down`.
