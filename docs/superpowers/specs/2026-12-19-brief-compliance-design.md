# Brief compliance: last day (2026-12-19 → submit 2026-12-20 15:00)

## Intent

Close the gaps between the app and `docs/brief/Monarch Take Home Brief LatamCent.pdf`, item by item, before the
repo goes public and the user writes the email. Nothing else.

## Gap list (from the brief audit, 2026-12-19)

| Brief | Gap | Fix |
|---|---|---|
| 02.2 "start discovery, follow its progress" | Discovery controls were removed today; only "Refresh public API" is left | **Run discovery** comes back with no login needed: public OpenAPI → public JavaScript read → cross-check of the captured private actions, with live progress |
| 03 fresh agent runs a private action, verified | The saved session is refused seconds after sign-in | The user runs a 2-minute test (sign out of Brevo in other browsers, sign in through the app). If the session lives: a fresh chat runs `contactLists.duplicate`, verified by a list read. If not: a documented gap |
| 04 "capture for each private action, mark which a fresh agent repeated" | 32/32 have captures; 0 repeated through the private binding | Only if 03 works: one fresh-agent replay suite over the private reads (cost stated, the user's yes first) |
| 04 "Can we sign in" | App sign-in was removed | Documented assumption: "sign in" = the reviewer signs in to their own Brevo account (step 1) |
| 05 instructions, catalog + replay evidence, known gaps | README misses the no-login discovery, js-discovery.json, app-map.md; NOTES.md still describes users and roles | README and NOTES.md updated; the user's own README text (stash@{0}) only with their word |

## Decisions

- Discovery without a session (user, 2026-12-19): reviewers never explore or record; the explorer and recording stay
  in the code for us, not in the UI. Signing in is only for running private actions.
- My call: the app runs the JavaScript read in TypeScript inside the discovery job (live progress, Docker has no
  Python); the Python `brevo-catalog discover-js` stays as the same algorithm for the CLI. Both write
  `catalog/<product>/js-discovery.json` with the same shape. Cost if wrong: one more port to drop.
- Out of scope: deploy, new private actions, app sign-in.

## Anti-goals

- No secrets, cookies or account data in the repo, catalog or examples (brief 06).
- No push, merge, visibility change or email without the user's yes.
