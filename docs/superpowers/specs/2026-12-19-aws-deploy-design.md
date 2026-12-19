# AWS deploy: design

Date: 2026-12-19. Branch: `live-evidence` (408a9cc). Deadline for the take-home: about 2026-12-20.

## Intent

A reviewer opens one HTTPS link, signs in with a username and password an admin gave them, and uses the agent against
the connected Brevo account: chat, dashboard, and (for admins) Connect and Catalog. The point is "the agent working and
the challenge done" (user, 2026-12-19), shown as a product, not a second project. The deploy exists to make that one
link possible, and to show the stack (TypeScript, AWS, a frontier LLM) running end to end.

## Decisions (made by the user)

- Access: a public HTTPS URL with the app's own login. Not an SSH tunnel.
- Address: no domain. `<elastic-ip-with-dashes>.sslip.io`, TLS from Let's Encrypt through Caddy.
- AWS: the user has an account and configures the AWS CLI themselves (`aws configure` or SSO). No keys pass through chat.
- Model: the Claude API with `ANTHROPIC_API_KEY`, not Bedrock. The key is stored in SSM Parameter Store.

## Decisions (mine, the user can override)

- One EC2 instance (`t3.medium`, Ubuntu 24.04, 30 GB gp3) running the existing Docker image plus a Caddy container.
  Why: the app is stateful (vault, users, catalog, in-memory sessions, a headed Chromium on Xvfb), so a single replica
  with a disk is the honest shape. ECS/App Runner would need EFS and still one task.
- Infrastructure as one CloudFormation template (`deploy/aws/stack.yaml`), driven by a TypeScript script
  (`scripts/aws/deploy.ts`) that calls the AWS CLI. Why: no new dependency, one file a reviewer can read, one command
  up and one command down. CDK would add a bootstrap step and a dependency for no gain at this size.
- Code reaches the instance as a `git archive` of `HEAD` uploaded to a private S3 bucket. Why: the GitHub repo is
  private, and this needs no deploy key. Uncommitted changes are not deployed.
- No SSH and no port 22. Shell access, if needed, is SSM Session Manager. Inbound is 80 and 443 only.
- The server gets its own `APP_SECRET` (generated once on the instance and kept next to the vault in `/opt/monarch/state`), never the local one. Its vault starts empty.
- State lives outside the code directory on the instance (`/opt/monarch/state/{data,catalog}`), so an update replaces
  the code and keeps users, vault, activity and catalog. The first install seeds `catalog/` from the bundle.
- noVNC (the browser the admin signs into Brevo with) is served at `/novnc/` through Caddy, behind the app's admin
  session (Caddy `forward_auth` to a new `GET /api/auth/admin-check`). The per-start VNC password stays as a second lock.

## Code changes the deploy needs (the deferred list)

1. Host and Origin checks accept the hosts in `ALLOWED_HOSTS` (comma list) as well as loopback; a public host's Origin
   must be `https://<host>`. Empty `ALLOWED_HOSTS` keeps today's local-only behaviour.
2. `mc_session` gets `Secure` when `COOKIE_SECURE=1`.
3. First-run setup: when `SETUP_TOKEN` is set, `POST /api/auth/setup` needs a matching `setupToken`; when
   `ALLOWED_HOSTS` is set and `SETUP_TOKEN` is empty, setup is refused. `/api/auth/state` says whether a token is needed,
   and the setup form shows the field.
4. Rate limit on login, setup and accept-invite: 10 failures per 15 minutes per username and per client IP, then 429.
   The client IP comes from `X-Forwarded-For` only when `TRUST_PROXY=1`.
5. Changing your password ends your other sessions (the current one stays).
6. Captures become admin-only. A replay is readable by an admin, or by the agent whose activity entry has that run id.
7. `PRODUCT_API_KEY` from the environment is applied only when it differs from the last one applied (a fingerprint
   kept in the vault), so "Forget" on the Connect page survives a restart.

Out of scope here: `c.set("user")` carrying the password hash (internal only), Bedrock, multi-instance, a custom domain,
backups beyond the EBS volume, CI/CD.

## Things only the user can do

- Install and configure the AWS CLI v2; approve the cost before the stack is created (about US$1.20 a day in us-east-1, plus Claude API usage:
  t3.medium, 30 GB gp3, one public IPv4; torn down with one command after the review).
- Read the setup token from the local file the script writes, and create the first admin.
- Add the Elastic IP to Brevo's authorised IPs (Brevo API keys are IP-restricted).
- Sign in to Brevo with email and password in the noVNC browser (Google sign-in is blocked in automated browsers), and
  enter any code Brevo sends for a new location.
- Invite the reviewer as an agent (or admin) and send them the link.

## Left to the builder

File layout inside `deploy/`, Caddyfile details, user-data structure, polling and timeouts in the script, wording of
messages, as long as the checks in the plan pass.
