import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { writeAtomic } from "../fsutil";

export type Role = "admin" | "agent";
export type User = { id: string; username: string; role: Role; active: boolean; createdAt: string; passwordHash?: string };
export type PublicUser = Omit<User, "passwordHash"> & { pendingInvite: boolean };

export class AuthError extends Error {
  constructor(message: string) { super(message); this.name = "AuthError"; }
}

/** What is on disk: a user plus, while an invite is open, the sha256 of its token and its expiry (epoch ms). */
type Rec = User & { inviteHash?: string; inviteExpires?: number };

const MIN_PASSWORD = 10;
const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
const USERNAME = /^[a-z0-9._-]{3,32}$/;
const INVALID_INVITE = "invite is invalid or expired";

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(pw, salt, 64).toString("hex")}`;
}

export function checkPassword(pw: string, hash: string): boolean {
  const m = /^scrypt\$([0-9a-f]{32})\$([0-9a-f]{128})$/.exec(hash);
  if (!m) return false;
  const key = scryptSync(pw, Buffer.from(m[1], "hex"), 64);
  return timingSafeEqual(key, Buffer.from(m[2], "hex"));
}

/** Checked against when there is no real hash, so every verify() costs exactly one scrypt. */
const DUMMY_HASH = hashPassword("");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const strip = ({ inviteHash: _h, inviteExpires: _e, ...user }: Rec): User => user;

function checkNewPassword(pw: string): void {
  if (pw.length < MIN_PASSWORD) throw new AuthError(`password must be at least ${MIN_PASSWORD} characters`);
}

export class UserStore {
  private chain: Promise<void> = Promise.resolve();
  private constructor(private file: string, private users: Rec[]) {}

  static async open(file: string): Promise<UserStore> {
    const users = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { users: Rec[] }).users : [];
    return new UserStore(file, users);
  }

  /** Serialised so concurrent mutations cannot rename an older snapshot over a newer one. */
  private save(): Promise<void> {
    const run = () => writeAtomic(this.file, JSON.stringify({ users: this.users }, null, 2), { mode: 0o600 });
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private normalize(username: string): string {
    const name = username.trim().toLowerCase();
    if (!USERNAME.test(name)) throw new AuthError("username must be 3–32 of a-z 0-9 . _ -");
    if (this.users.some((u) => u.username === name)) throw new AuthError("username is taken");
    return name;
  }

  private newRec(username: string, role: Role): Rec {
    return { id: randomUUID(), username, role, active: true, createdAt: new Date().toISOString() };
  }

  private openInvite(rec: Rec): string {
    const token = randomBytes(32).toString("hex");
    rec.inviteHash = sha256(token);
    rec.inviteExpires = Date.now() + INVITE_TTL_MS;
    return token;
  }

  count(): number { return this.users.length; }

  async createAdmin(username: string, password: string): Promise<User> {
    if (this.users.length > 0) throw new AuthError("setup is already done");
    const name = this.normalize(username);
    checkNewPassword(password);
    const rec = this.newRec(name, "admin");
    rec.passwordHash = hashPassword(password);
    this.users.push(rec);
    await this.save();
    return strip(rec);
  }

  async invite(username: string, role: Role): Promise<{ user: User; token: string }> {
    const rec = this.newRec(this.normalize(username), role);
    const token = this.openInvite(rec);
    this.users.push(rec);
    await this.save();
    return { user: strip(rec), token };
  }

  async reinvite(userId: string): Promise<string> {
    const rec = this.users.find((u) => u.id === userId);
    if (!rec) throw new AuthError("user not found");
    if (rec.passwordHash) throw new AuthError("user already accepted the invite");
    const token = this.openInvite(rec);
    await this.save();
    return token;
  }

  async acceptInvite(token: string, password: string): Promise<User> {
    const h = sha256(token);
    const rec = this.users.find((u) => u.inviteHash === h);
    if (!rec || !rec.active || (rec.inviteExpires ?? 0) < Date.now()) throw new AuthError(INVALID_INVITE);
    checkNewPassword(password);
    rec.passwordHash = hashPassword(password);
    rec.inviteHash = undefined;
    rec.inviteExpires = undefined;
    await this.save();
    return strip(rec);
  }

  verify(username: string, password: string): User | null {
    const rec = this.users.find((u) => u.username === username.trim().toLowerCase());
    // Exactly one scrypt in every case (known, unknown, pending), so timing does not reveal which usernames exist.
    const ok = checkPassword(password, rec?.passwordHash ?? DUMMY_HASH);
    return rec && rec.passwordHash && rec.active && ok ? strip(rec) : null;
  }

  get(id: string): User | undefined {
    const rec = this.users.find((u) => u.id === id);
    return rec && strip(rec);
  }

  list(): PublicUser[] {
    return this.users.map((rec) => {
      const { passwordHash: _p, ...user } = strip(rec);
      return { ...user, pendingInvite: !rec.passwordHash && !!rec.inviteHash };
    });
  }

  async setActive(id: string, active: boolean): Promise<void> {
    const rec = this.users.find((u) => u.id === id);
    if (!rec) throw new AuthError("user not found");
    rec.active = active;
    await this.save();
  }

  async setPassword(id: string, oldPw: string, newPw: string): Promise<void> {
    const rec = this.users.find((u) => u.id === id);
    if (!rec?.passwordHash || !checkPassword(oldPw, rec.passwordHash)) throw new AuthError("current password is wrong");
    checkNewPassword(newPw);
    rec.passwordHash = hashPassword(newPw);
    await this.save();
  }
}
