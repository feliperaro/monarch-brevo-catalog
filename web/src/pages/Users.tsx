import { useEffect, useRef, useState } from "react";
import { api, type PublicUser, type Role } from "../api";

export function Users() {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [err, setErr] = useState("");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<Role>("agent");
  // The link is shown once, in memory only: never stored, never logged.
  const [link, setLink] = useState<{ username: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const linkRef = useRef<HTMLInputElement>(null);

  const load = () => api.users().then((r) => setUsers(r.users)).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  const guard = async (fn: () => Promise<void>) => {
    setErr("");
    try { await fn(); } catch (e) { setErr((e as Error).message); }
    await load();
  };
  const show = (name: string, inviteUrl: string) => { setLink({ username: name, url: location.origin + inviteUrl }); setCopied(false); };
  const invite = (ev: React.FormEvent) => { ev.preventDefault(); guard(async () => { const r = await api.invite(username.trim(), role); show(r.user.username, r.inviteUrl); setUsername(""); }); };
  const copy = async () => {
    if (!link) return;
    try { await navigator.clipboard.writeText(link.url); setCopied(true); }
    catch { linkRef.current?.select(); }
  };

  return (
    <section>
      <h2>Users</h2>
      {err && <p className="error">{err}</p>}
      <form className="row wrap" onSubmit={invite}>
        <input placeholder="username" value={username} onChange={(e) => setUsername(e.target.value)} />
        <select value={role} onChange={(e) => setRole(e.target.value as Role)}><option value="agent">agent</option><option value="admin">admin</option></select>
        <button className="primary" disabled={!username.trim()}>Invite</button>
      </form>
      {link && (
        <div className="note">
          <p>Invite link for {link.username}. It is shown only once: copy it now.</p>
          <div className="row">
            <input ref={linkRef} className="grow mono" readOnly value={link.url} onFocus={(e) => e.target.select()} />
            <button onClick={copy}>{copied ? "Copied" : "Copy"}</button>
            <button onClick={() => setLink(null)}>Dismiss</button>
          </div>
        </div>
      )}
      <table className="actions users">
        <thead><tr><th>Username</th><th>Role</th><th>Active</th><th>Pending invite</th><th></th></tr></thead>
        <tbody>{users.map((u) => (
          <tr key={u.id}>
            <td>{u.username}</td><td>{u.role}</td><td>{u.active ? "yes" : "no"}</td><td>{u.pendingInvite ? "yes" : "no"}</td>
            <td><div className="row">
              <button className="small" onClick={() => guard(async () => { const r = await api.reinvite(u.id); show(u.username, r.inviteUrl); })}>New link</button>
              <button className="small" onClick={() => guard(async () => { await api.setActive(u.id, !u.active); })}>{u.active ? "Deactivate" : "Activate"}</button></div>
            </td>
          </tr>))}</tbody>
      </table>
    </section>
  );
}
