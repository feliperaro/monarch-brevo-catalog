# Fresh-agent replay report: brevo, writes run (stopped when the Anthropic API credit ran out)

Generated 2026-12-20T04:08:26.281Z by `npm run replay:suite`. Each row is a **new chat** whose agent saw only the catalog tools.

Catalog: 371 actions · verified 30 · failed 0

| Action | Visibility | Verb | Binding used | Result | Verified by | Status per binding | Replay run | Captures | tokens in/out | est. $ | seconds | Agent's last line |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Delete a contact list (`contactLists.delete`) | private | delete | - | not executed | - | private: untested | - | [1013-0](captures/4a786cdf09-1797660321013-0.json) | 25188/1136 | 0.028 | 20.3 | RESULT: failed - user declined the contactLists.delete call; test list id 8 still exists |
| Duplicate a contact list (`contactLists.duplicate`) | private | create | private | ok | - | private: untested | [34a02672](replays/34a02672-0b48-427d-949c-6ed98b084bee.json) | [4519-0](captures/5873f521fe-1797660304519-0.json) | 12472/734 | 0.017 | 18.2 | RESULT: ok |
| Count contacts matching a filter (`contacts.countMatching`) | private | read | - | not executed | - | private: untested | - | [2966-0](captures/732f16ea9b-1797660222966-0.json) | 4/57 | 0.001 | 3.3 | error: 400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits. (request |
| Query contacts by filter (`contacts.query`) | private | read | - | not executed | - | private: untested | - | [3538-0](captures/1a4cc48277-1797660223538-0.json) | 0/0 | 0.000 | 1.5 | error: 400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits. (request |
| Update a list (`contacts.updateList`) | both | update | - | not executed | - | public: untested, private: untested | - | [7952-0](captures/e15348a01b-1797660277952-0.json) | 0/0 | 0.000 | 1.5 | error: 400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits. (request |
| Count segments (`segments.count`) | private | read | - | not executed | - | private: untested | - | [4078-0](captures/da17543977-1797660224078-0.json) | 0/0 | 0.000 | 0.4 | error: 400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits. (request |
| Create a list (`contacts.createList`) | both | create | - | not executed | - | public: verified, private: untested | - | [3621-0](captures/d00e6b1c4d-1797660243621-0.json) | 0/0 | 0.000 | 0.3 | error: 400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits. (request |

**Totals:** 0/7 succeeded (0%) · 37664 tokens in (37628 from cache) / 1927 out · est. $0.05 at Claude Opus 5.5 rates · 45 s (6.5 s per action)

Status after this run: 30 actions verified in total.
