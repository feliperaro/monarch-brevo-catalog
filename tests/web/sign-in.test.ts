import { test, expect } from "vitest";
import { EXPIRED_SESSION_HELP, keepsLoginWindow } from "../../web/src/signIn";

// Final review I2: a refused "I'm signed in" (device check not finished) keeps the window and its button.
test("a refused finish while the device check is open keeps the login window", () => {
  expect(keepsLoginWindow(`The login window is not on brevo.com's app yet. Finish signing in, including any 2FA or new-device check (a code by email), until the dashboard shows, then click "I'm signed in" again.`)).toBe(true);
});
test("a lost login window (closed, or the server restarted) does not", () => {
  expect(keepsLoginWindow("login window not found: it was closed or the server restarted. Start again.")).toBe(false);
});

// Final review M1: the expired-session help names only steps the card has (no "close your other tabs").
test("the expired-session help names only steps the card has", () => {
  expect(EXPIRED_SESSION_HELP).toBe("Brevo rejected the saved session. Click Forget, then sign in here again.");
});
