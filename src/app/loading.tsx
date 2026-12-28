// Shown instantly while a page loads, so every click responds at once (the sidebar and top bar stay in place).
// Pure markup and CSS: no data, no scripts. Next.js prefetches it with each link, so it appears without a server trip.
export default function Loading() {
  return (
    <div className="ds-loading" role="status" aria-live="polite" aria-label="Loading">
      <div className="ds-skel ds-skel-title" />
      <div className="ds-skel ds-skel-line" />
      <div className="ds-skel-grid">
        <div className="ds-skel ds-skel-card" /><div className="ds-skel ds-skel-card" /><div className="ds-skel ds-skel-card" />
      </div>
      <div className="ds-skel ds-skel-block" />
    </div>
  );
}
