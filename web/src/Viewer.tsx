/**
 * The app's browser, shown in the page. In Docker the browser runs on a virtual display inside the container and
 * noVNC streams it here; you can click and type in it (sign in, record a flow). Run locally there is no viewer:
 * the browser opens as a normal window on your desktop.
 */
export function Viewer({ url, label }: { url: string | null | undefined; label: string }) {
  if (!url) return null;
  return (
    <div className="viewer">
      <div className="row"><span className="muted small grow">{label}</span><a className="small" href={url} target="_blank" rel="noreferrer">open in a new tab</a></div>
      <iframe src={url} title={label} />
    </div>
  );
}
