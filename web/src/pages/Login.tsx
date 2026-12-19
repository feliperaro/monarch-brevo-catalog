import { useState } from "react";
import { api, type PublicUser } from "../api";

/** Sign-in; on a fresh install (no users yet) the same card creates the first admin. */
export function Login({ setupNeeded, onSignedIn }: { setupNeeded: boolean; onSignedIn: (u: PublicUser) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = setupNeeded ? await api.setup(username, password) : await api.login(username, password);
      onSignedIn(r.user);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="auth-wrap">
      <form className="card auth-card" onSubmit={submit}>
        <h2>{setupNeeded ? "Create the first admin" : "Sign in"}</h2>
        {setupNeeded && <p className="muted">No users exist yet. This account will be the admin and can invite everyone else.</p>}
        <label>Username<input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus /></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setupNeeded ? "new-password" : "current-password"} /></label>
        {setupNeeded && <p className="muted small">At least 10 characters.</p>}
        {err && <p className="error">{err}</p>}
        <button className="primary" type="submit" disabled={busy || !username || !password}>{setupNeeded ? "Create admin" : "Sign in"}</button>
      </form>
    </div>
  );
}
