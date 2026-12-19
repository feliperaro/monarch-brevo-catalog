import type { Role } from "../../server/auth/users";

export type Tab = "chat" | "dashboard" | "admin:connect" | "admin:catalog" | "admin:users";

export function tabsFor(role: Role): Tab[] {
  const base: Tab[] = ["chat", "dashboard"];
  return role === "admin" ? [...base, "admin:connect", "admin:catalog", "admin:users"] : base;
}
