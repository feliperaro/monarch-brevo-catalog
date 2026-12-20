/**
 * Whether a refused "I'm signed in" leaves the login window usable. Only a lost window (closed, or the server restarted)
 * ends it; a refusal during 2FA or a new-device check asks to finish there and click again, so the button must stay.
 */
export function keepsLoginWindow(message: string): boolean {
  return !/login window not found/i.test(message);
}

/** What an expired saved session asks for: only the buttons the card shows (Forget, then Sign in). */
export const EXPIRED_SESSION_HELP = "Brevo rejected the saved session. Click Forget, then sign in here again.";
