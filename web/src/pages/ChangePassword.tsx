import { useState } from "react";
import { api } from "../api";

export function ChangePassword({ onClose }: { onClose: () => void }) {
  const [oldPassword, setOld] = useState("");
  const [newPassword, setNew] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    try { await api.changePassword(oldPassword, newPassword); setDone(true); setOld(""); setNew(""); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <form className="card pw-form" onSubmit={submit}>
      <h3>Change password</h3>
      <label>Current password<input type="password" value={oldPassword} onChange={(e) => setOld(e.target.value)} autoComplete="current-password" /></label>
      <label>New password<input type="password" value={newPassword} onChange={(e) => setNew(e.target.value)} autoComplete="new-password" /></label>
      {err && <p className="error">{err}</p>}
      {done && <p className="ok-text">Password changed.</p>}
      <div className="row"><button className="primary" type="submit" disabled={!oldPassword || !newPassword}>Change</button><button type="button" onClick={onClose}>Close</button></div>
    </form>
  );
}
