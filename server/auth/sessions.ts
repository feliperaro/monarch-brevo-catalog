import { randomBytes } from "node:crypto";
import type { User } from "./users";

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** In-memory sessions: a server restart signs everyone out. */
export class Sessions {
  private byToken = new Map<string, { userId: string; expires: number }>();

  create(user: User): string {
    const token = randomBytes(32).toString("hex");
    this.byToken.set(token, { userId: user.id, expires: Date.now() + SESSION_TTL_MS });
    return token;
  }

  get(token: string): { userId: string } | undefined {
    const s = this.byToken.get(token);
    if (!s) return undefined;
    if (s.expires <= Date.now()) { this.byToken.delete(token); return undefined; }
    return { userId: s.userId };
  }

  endFor(userId: string): void {
    for (const [t, s] of this.byToken) if (s.userId === userId) this.byToken.delete(t);
  }

  end(token: string): void { this.byToken.delete(token); }
}
