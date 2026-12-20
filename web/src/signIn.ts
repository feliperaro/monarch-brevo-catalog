/**
 * Whether a refused "I'm signed in" leaves the login window usable. Only a lost window (closed, or the server restarted)
 * ends it; a refusal during 2FA or a new-device check asks to finish there and click again, so the button must stay.
 */
export function keepsLoginWindow(message: string): boolean {
  return !/login window not found/i.test(message);
}
