/** What a person reads when a model call fails: a plain next step for the failures they can fix, the error's own text otherwise. */
export function modelErrorText(e: unknown): string {
  const message = (e as Error)?.message ?? String(e);
  const status = typeof (e as { status?: unknown })?.status === "number" ? (e as { status: number }).status : undefined;
  const type = (e as { error?: { error?: { type?: string } } })?.error?.error?.type;
  if (status === 400 && /credit balance is too low/i.test(message)) return "The model's account is out of credit. Add credit to the Anthropic account whose key is in .env (Plans & Billing), then try again.";
  if (status === 401 || type === "authentication_error") return "The model's API key was refused: check ANTHROPIC_API_KEY in .env, then restart the server.";
  if (status === 429 || type === "rate_limit_error") return "The model is rate-limited right now: wait a minute, then try again.";
  if (status === 529 || type === "overloaded_error") return "The model is overloaded right now: try again in a minute.";
  return message;
}
