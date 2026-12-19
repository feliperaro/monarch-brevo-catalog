import { useState } from "react";
import { api, type PublicUser } from "../api";

/** /invite#<token>: choose a password and sign in. The token leaves the address bar once it is used. */
export function AcceptInvite({ token, onSignedIn }: { token: string; onSignedIn: (u: PublicUser) => void }) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== again) { setErr("passwords do not match"); return; }
    setBusy(true); setErr("");
    try {
      const r = await api.acceptInvite(token, password);
      history.replaceState(null, "", "/");
      onSignedIn(r.user);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="auth-wrap">
      <form className="card auth-card" onSubmit={submit}>
        <h2>Accept your invite</h2>
        <p className="muted">Choose a password to finish creating your account.</p>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus /></label>
        <label>Repeat password<input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" /></label>
        <p className="muted small">At least 10 characters.</p>
        {err && <p className="error">{err}</p>}
        <button className="primary" type="submit" disabled={busy || !password}>Set password and sign in</button>
      </form>
    </div>
  );
}
