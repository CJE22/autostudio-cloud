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
