/** How long a delete / send waits for the person's answer before it is declined. */
export const APPROVAL_TIMEOUT_MS = 15 * 60_000;

/**
 * Registers a pending approval under `id` and waits for the answer. With no answer in time it declines, removes the
 * entry and calls `onExpire(id)` so the chat can say the card expired instead of leaving it looking pending.
 */
export function waitForApproval(pending: Map<string, (ok: boolean) => void>, id: string, onExpire: (id: string) => void, ms = APPROVAL_TIMEOUT_MS): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => { if (pending.delete(id)) { onExpire(id); resolve(false); } }, ms);
    pending.set(id, (ok) => { clearTimeout(timer); resolve(ok); });
  });
}
