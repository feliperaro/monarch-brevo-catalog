# Users, roles and a product-shaped UI: design

**Date:** 2026-12-18. **Status:** for the user's review.

## Intent

The user said why they want this: so the reviewer sees the system as a product. Today the app has three equal tabs
(Connect, Catalog, Chat), no users, and one Brevo account per install. The goal is for it to read as something a team
would use:
- **For agents:** the chat is the first screen, next to a dashboard.
- **For admins:** setting up the account and the catalog happens in a separate area.
- **For everyone:** you sign in with a username and password, and an admin invites the agents.

## Goals

- **Login:** sign in with a username and password. Passwords are stored as scrypt hashes, never as plain text.
- **Roles:** two of them, `admin` and `agent`.
  - The **first admin** is created on a setup screen that appears only while no user exists.
  - **Admins invite agents.** The admin types a username and gets a one-time link, valid for 72 hours, where the agent
    sets their own password. The admin can also deactivate a user or issue a new link.
- **Permissions enforced by the server on every route.** Hiding a button is not a permission. A test walks every API
  route for every role.
- **Chat is the home screen**, with a dashboard beside it in the navigation.
- **Connect, Catalog (discovery, recording, explorer) and Users live under "Admin".**
- **Dashboard:**
  - the connection status (Brevo API key, web session, Claude)
  - catalog counts (public, private, both)
  - actions run, how many were verified, how many failed, and the last 10 actions
  - an agent sees only their own activity; an admin sees everyone's

## Permissions

| Who | Can |
|---|---|
| **Admin only** | Connect or forget the Brevo account (API key, web session). Run discovery, recording and the explorer. Invite, re-invite and deactivate users. See everyone's activity. Run **delete** and **send** actions in chat, after the usual approval. |
| **Agent and admin** | Chat with the agent and run read, create and update actions, with approval where the app asks today. See the dashboard. Open captures and replays linked from the chat. Change their own password. Sign out. |
| **Only the chat's owner** | Send messages in a chat and approve its pending actions. An admin cannot approve inside an agent's chat. |

**Ruling (mine): there is no "agent only" action.** An admin who can't use the chat can't test what they set up. The
real separation is per person: a chat and its approvals belong to whoever started it. The agent's limit is that delete
and send need an admin. In an agent's chat, those actions return "this action needs an admin" and never run.

## Constraints

- **The existing local-only checks stay:** Host, Origin and JSON bodies. The session cookie is `HttpOnly`,
  `SameSite=Strict` and named `mc_session`.
- **No new dependencies.** Hashing and tokens come from `node:crypto`.
- **Files:** users, invites and the activity log live in `data/`, which is gitignored. Nothing about users is ever
  committed.
- **Sessions live in memory** (ruling): a server restart signs everyone out. This is acceptable for a local or Docker
  install, and it means there is no session file to protect.
- **The Python client and the CLI scripts are unchanged.** They read the vault directly and never go through the HTTP
  API.
- **Code, docs and UI text stay in English**, the deliverable's language.

## Approaches considered

1. **Server-side sessions plus a route permission table (chosen).** One table maps each route to `public`, `any` or
   `admin`. The middleware enforces it, and a test checks every route against it. This fits Hono, adds no dependencies
   and makes the permission model easy to read in one place, which matters to a reviewer.
2. **JWT in a cookie.** Signed tokens, no session store. This was rejected because deactivating a user would not take
   effect until the token expires, unless a deny-list is added, which is a session store again.
3. **An external identity provider (OAuth, Auth0, Cognito).** This was rejected because it needs accounts and network
   setup that a reviewer running Docker doesn't have, and the 72-hour window doesn't allow it.

## Product (which Brevo account the team uses)

Today each browser keeps the product id in `localStorage`. Agents never visit Connect, so the server keeps the team's
product (ruling): `data/workspace.json` holds `{product, productUrl}`, set when an admin runs Detect.
`GET /api/workspace` returns it to everyone who is signed in.

## Screen sketch

```
┌ Agent Catalog ── Chat · Dashboard · Admin ▾ (Connect · Catalog · Users) ──── felipe (admin) · Sign out ┐
│ Chat (home)                                    │
└────────────────────────────────────────────────┘
Signed out: Login (username, password) · first run: "Create the admin account" · invite link: "Set your password"
An agent's header: Chat · Dashboard ──── ana (agent) · Sign out
```

## Left to the builder

The styling, using the existing `styles.css`, and the exact layout of the dashboard cards.
