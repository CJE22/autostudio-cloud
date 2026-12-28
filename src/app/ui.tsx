import Link from "next/link";
import type { ReactNode } from "react";

export function Page({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (<><div className="ds-head"><div><h1>{title}</h1><p className="sub">{sub}</p></div></div>{children}</>);
}

export function Card({ title, children, right, id }: { title?: string; children: ReactNode; right?: ReactNode; id?: string }) {
  return (
    <section className="card" id={id}>
      {(title || right) && <div className="spread"><h2>{title}</h2>{right}</div>}
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Badge({ tone = "", children }: { tone?: "" | "ok" | "warn" | "bad" | "info"; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

/** Marks a capability that is not built yet, with the phase it belongs to - never shown as working. */
export function NotYet({ phase, children }: { phase: number; children: ReactNode }) {
  return <p className="phase">Not connected yet: {children} (Phase {phase}).</p>;
}

export const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** Page navigation for long lists: "Showing 1-10 of 113 · ← Previous · Next →". href(page) builds each link. */
export function Pager({ page, pages, total, size, href, noun = "items" }: { page: number; pages: number; total: number; size: number; href: (p: number) => string; noun?: string }) {
  if (total <= size) return null;
  const from = (page - 1) * size + 1, to = Math.min(total, page * size);
  return (
    <nav className="ds-pager row small" aria-label="Pages" style={{ margin: "12px 0", gap: 12, alignItems: "center" }}>
      <span className="muted">{from.toLocaleString()}–{to.toLocaleString()} of {total.toLocaleString()} {noun}</span>
      {page > 1 ? <Link href={href(page - 1)}>← Previous</Link> : <span className="muted">← Previous</span>}
      <span>Page {page} of {pages}</span>
      {page < pages ? <Link href={href(page + 1)}>Next →</Link> : <span className="muted">Next →</span>}
    </nav>
  );
}

/** Reads ?page= safely. */
export function pageOf(raw: string | undefined, pages: number): number {
  const n = Math.floor(Number(raw) || 1);
  return Math.min(Math.max(1, n), Math.max(1, pages));
}
