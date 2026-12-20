# Evidence

Everything that shows the catalog works, in one place. Nothing here is a copy:
each link points to the file the app and the replay suite actually use.

## Brief 03: a fresh agent executes a private action

- **Action:** `contactLists.duplicate` ("Duplicate a contact list"). It is
  private only, because Brevo's public API cannot duplicate a list.
- **Fresh agent:** a new chat whose agent knows only the catalog tools
  (`search_catalog`, `describe_action`, `execute_action`).
- **No UI automation:** the agent sent one HTTP request with the saved web
  session, `POST https://contacts-api-v2.brevo.com/lists/duplicate`, and Brevo
  answered **201**.
- **How it was verified:** the agent then read the lists again through a
  private read, and the new list was there. Only then did the catalog mark
  the action `verified`. The first run of this proof was also checked by
  hand in Brevo's own Lists page.
- **Files:**
  - [`catalog/brevo/REPLAY_REPORT-proof.md`](catalog/brevo/REPLAY_REPORT-proof.md):
    the report for this run, 1/1 verified.
  - [`catalog/brevo/replays/94e61086-3b6b-4974-85b2-48f32c570559.json`](catalog/brevo/replays/94e61086-3b6b-4974-85b2-48f32c570559.json):
    the run itself (request, status and response shape).
  - The first proof run:
    [`40ada0c7-8b0e-445a-a21b-87f9aea45ce6.json`](catalog/brevo/replays/40ada0c7-8b0e-445a-a21b-87f9aea45ce6.json).

## Replay coverage

- **371 actions** in [`catalog/brevo/catalog.json`](catalog/brevo/catalog.json):
  339 public, 26 private, 6 both.
- **31 verified by a fresh agent:** 22 private, 5 both, 4 public.
- **Reports:**
  - [`catalog/brevo/REPLAY_REPORT.md`](catalog/brevo/REPLAY_REPORT.md): private
    and both reads, one new chat each.
  - [`catalog/brevo/REPLAY_REPORT-writes.md`](catalog/brevo/REPLAY_REPORT-writes.md):
    the writes run, stopped when the model's API credit ran out.
  - [`catalog/brevo/REPLAY_REPORT-proof.md`](catalog/brevo/REPLAY_REPORT-proof.md):
    the brief 03 proof above.
- Each action's own `replay` field in `catalog.json` lists its runs per
  binding, and the app's **Tested** column shows it.

## Captures for every private action

- All 32 private and both actions have at least one capture:
  [`catalog/brevo/captures/`](catalog/brevo/captures/) (65 files).
- Each private binding names its capture in `source.captureIds`.
- Every replay run is saved in [`catalog/brevo/replays/`](catalog/brevo/replays/)
  (57 files).
- Captures and replays keep the request and the shape of the response, not
  its values. Keys, cookies and tokens are redacted, and
  `npm run check:secrets` scans the folder.

## What "verified" means

- An HTTP 2xx alone does not count. A live run showed why: a contact was
  created (201) with a first name, but the name was not saved, because this
  account names that field differently.
- A **read** is verified when it returns 2xx.
- A **write** is verified when a later read in the same chat returns the value
  that was written.
- A **delete** is verified when a later read of its id answers 404.

## Repeat it with your own account

```bash
npm run replay:suite -- --product brevo            # reads only
npm run replay:suite -- --product brevo --writes   # writes too, with mc-test- names
```

The suite never runs a delete unattended. See the [README](README.md) for
setup, and its [Catalog format](README.md#catalog-format) section for how an
action is shaped.
