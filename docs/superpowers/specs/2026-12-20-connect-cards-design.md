# Connect: the ways to connect live inside their connection (design)

Short design for a small change. Agreed with the owner in conversation on 2026-12-20; the reviewer simulation that
found it is in the owner's local notes.

## Intent

On step 1 the two method cards (API key, Sign in) sit under a separate "Brevo · 2 ways to connect" heading with
upper-case captions ("① Public actions · found in the product's public OpenAPI spec"). Nothing ties them to the
Brevo row in the Connections list above, and the cards repeat long text a reviewer does not need. The owner wants
the cards to belong to their connection and the text cleared. A reviewer must still learn which key to use, where
it is entered and that it is stored securely (brief 02.3), and must be able to recover from Brevo's IP block
without leaving the card stuck.

## Goals

1. The selected connection's row opens and holds its method cards. Other rows stay closed until selected.
2. Gone: the "<Product> · N ways to connect" heading, the ①② captions, the spec's raw `guidance` text, the server's
   sign-in `guidance`, and the hard-coded "Brevo's internal API…" paragraph.
3. Each card keeps one short line:
   - API key, Brevo: "Brevo: Settings → SMTP & API → API Keys → Generate a new API key." Other products:
     "Create one in the product's API settings." Both followed by "Stored encrypted on this machine, never shown again."
   - Sign in: "Opens <login host> (<options>) in its own window. You sign in; the session is stored encrypted."
     When the login browser is shown in the page (Docker's noVNC viewer), "in the browser below" replaces
     "in its own window". No options found: the parenthesis is left out.
4. A save refused by Brevo's IP block shows the same approval panel as a saved key refused later: the address,
   **Open Authorised IPs ↗**, and a retry button. Here the retry is **I approved it, save again**, and it saves the
   key still in the field.

## Non-goals

- No server change. The API already returns `ip` with a blocked save (`tests/api.test.ts`, "saving a key from a
  blocked IP…").
- No change to the row's summary marks, the add-product flow, the Next button, steps 2 and 3.
- OAuth stays hidden (`shownMethods`).

## Anti-goals

- Losing the evidence that the app *identified* the methods: the sign-in line names the login host and options
  Detect found, and each card exists only because Detect found that method.
- Brevo-specific text shown for another product.

## Approaches

1. **Accordion row (chosen):** the selected row is a header button plus a body holding the cards. Keeps one list,
   reads as "this connection's doors", and needs no new navigation.
2. Cards beside the list (master/detail): more room, but the list is usually one row long, so it leaves a column
   empty and still separates the cards from their row.
3. Keep the separate section with a "Brevo" header that points up: cheapest, but it does not fix the disconnect
   the owner named.

## Left to the builder

Spacing, the body's background, and the breakpoint where the two cards stack.
