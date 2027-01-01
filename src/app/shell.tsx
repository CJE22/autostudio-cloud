"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";

type Sub = { href: string; label: string; match?: (p: string, q: URLSearchParams) => boolean };
type Section = { key: string; label: string; href: string; icon: string; match: (p: string) => boolean; subs?: Sub[] };

// Stroke icons (24 x 24), drawn here so no icon library is needed.
const I = {
  overview: "M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 9h8V3h-8z",
  discover: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.35-4.35",
  prospects: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  clients: "M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6",
  studio: "M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  portfolio: "M3 3h18v18H3zM3 16l5-5 4 4 3-3 6 6M15.5 8.5a1 1 0 1 0 0 .01",
  business: "M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  bell: "M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0",
  menu: "M3 6h18M3 12h18M3 18h18",
  collapse: "M15 18l-6-6 6-6",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.35-4.35",
};
export function Icon({ d, size = 18 }: { d: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}

const tab = (...t: string[]) => (p: string, q: URLSearchParams) => p === "/settings" && t.includes(q.get("tab") ?? "business");
// Everyday navigation only. Technical and experimental tools sit one level down (Studio → Testing, Settings → Advanced).
// Testing and experimental photography tools live under Settings → Advanced settings
const TOOLS = ["/studio/testing", "/studio/concepts", "/studio/collections", "/studio/classify", "/studio/report", "/studio/profiles", "/studio/autoscene", "/studio/simple", "/studio/library", "/studio/lots"];
const SECTIONS: Section[] = [
  { key: "home", label: "Home", href: "/", icon: I.overview, match: (p) => p === "/" || p === "/search" || p === "/notifications" },
  { key: "discover", label: "Discover", href: "/discover", icon: I.discover, match: (p) => p.startsWith("/discover"),
    subs: [{ href: "/discover", label: "Dealerships", match: (p) => p === "/discover" }, { href: "/discover/review", label: "Photo review" }, { href: "/discover/verification", label: "Website checks" }] },
  { key: "prospects", label: "Prospects", href: "/prospects", icon: I.prospects, match: (p) => p.startsWith("/prospects") },
  { key: "clients", label: "Clients", href: "/clients", icon: I.clients, match: (p) => p.startsWith("/clients") },
  { key: "studio", label: "Studio", href: "/studio", icon: I.studio, match: (p) => p.startsWith("/studio") && !TOOLS.some((t) => p.startsWith(t)),
    subs: [
      { href: "/studio/new", label: "Create", match: (p) => p === "/studio/new" },
      { href: "/studio", label: "Jobs", match: (p) => p === "/studio" || p === "/studio/home" || p.startsWith("/studio/batches") || p.startsWith("/studio/jobs") },
      { href: "/studio/review", label: "Review", match: (p) => p === "/studio/review" || p === "/studio/workspace" || p.startsWith("/studio/photos") },
      { href: "/studio/galleries", label: "Completed", match: (p, q) => p === "/studio/galleries" && !q.get("tools") }] },
  { key: "portfolio", label: "Portfolio", href: "/portfolio", icon: I.portfolio, match: (p) => p.startsWith("/portfolio"),
    subs: [{ href: "/portfolio", label: "Sample work", match: (p, q) => p === "/portfolio" && !q.get("collection") }, { href: "/portfolio?collection=1", label: "Photography styles", match: (p, q) => p === "/portfolio" && !!q.get("collection") }] },
  { key: "business", label: "Business", href: "/business", icon: I.business, match: (p) => p.startsWith("/business") },
  { key: "settings", label: "Settings", href: "/settings", icon: I.settings, match: (p) => p.startsWith("/settings") || TOOLS.some((t) => p.startsWith(t)),
    subs: [
      { href: "/settings?tab=business", label: "Business profile", match: tab("business") },
      { href: "/settings?tab=photography", label: "Photography preferences", match: tab("photography") },
      { href: "/settings?tab=advanced", label: "Integrations", match: tab("advanced") },
      { href: "/settings?tab=spending", label: "Spending & credit limits", match: tab("spending") },
      { href: "/settings?tab=appearance", label: "Appearance", match: tab("appearance") },
      { href: "/settings?tab=system", label: "Advanced settings", match: (p, q) => tab("system", "research", "quality", "storage", "permissions")(p, q) || TOOLS.some((t) => p.startsWith(t)) }] },
];

export function Shell({ children, unread, attention, account, theme, db }: { children: ReactNode; unread: number; attention: number;
  account: { name: string; business: string }; theme: string; db: string }) {
  const path = usePathname(); const q = useSearchParams();
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [menu, setMenu] = useState(false);
  useEffect(() => { try { setCollapsed(localStorage.getItem("as_side") === "1"); } catch { /* storage unavailable */ } }, []);
  useEffect(() => { setMobile(false); setMenu(false); }, [path]);
  const toggle = () => { const v = !collapsed; setCollapsed(v); try { localStorage.setItem("as_side", v ? "1" : "0"); } catch { /* ignore */ } };
  const active = SECTIONS.find((s) => s.match(path)) ?? SECTIONS[0];
  const here = `${path}${q.toString() ? `?${q}` : ""}`;
  // a dealer presentation is shown without the application around it
  const presenting = path === "/portfolio" && q.get("present") === "1";
  if (presenting) return <>{children}</>;
  return (
    <div className={`ds-app${collapsed ? " is-collapsed" : ""}${mobile ? " is-open" : ""}`}>
      <aside className="ds-side" aria-label="Main navigation">
        <div className="ds-brand">
          <span className="ds-mark" aria-hidden="true">A</span>
          <span className="ds-brand-text">AutoStudio</span>
          <button className="ds-icon-btn ds-collapse" onClick={toggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand" : "Collapse"}><Icon d={I.collapse} size={16} /></button>
        </div>
        <nav className="ds-nav">
          {SECTIONS.map((s) => (
            <Link key={s.key} href={s.href} className={s.key === active.key ? "on" : ""} title={collapsed ? s.label : undefined}>
              <Icon d={s.icon} /><span>{s.label}</span>
            </Link>))}
        </nav>
        <div className="ds-side-foot"><span className="ds-dot" /> <span>Data: {db}</span></div>
      </aside>
      {mobile && <div className="ds-scrim" onClick={() => setMobile(false)} />}
      <div className="ds-main">
        <header className="ds-top">
          <button className="ds-icon-btn ds-burger" onClick={() => setMobile(true)} aria-label="Open navigation"><Icon d={I.menu} /></button>
          <div className="ds-crumb">{active.label}</div>
          <form action="/search" className="ds-search" role="search">
            <Icon d={I.search} size={16} />
            <input name="q" placeholder="Search dealerships, clients, galleries" defaultValue={path === "/search" ? q.get("q") ?? "" : ""} aria-label="Search" />
          </form>
          <Link href="/notifications" className="ds-icon-btn ds-bell" aria-label={`Notifications (${unread} unread)`} title="Notifications">
            <Icon d={I.bell} />{unread > 0 && <span className={`ds-count${attention ? " hot" : ""}`}>{unread > 99 ? "99+" : unread}</span>}
          </Link>
          <div className="ds-account">
            <button className="ds-avatar" onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu} title={account.name}>{(account.name.trim()[0] ?? "A").toUpperCase()}</button>
            {menu && <div className="ds-menu" role="menu">
              <div className="ds-menu-head"><b>{account.name}</b><span>{account.business}</span></div>
              <Link href="/settings?tab=business" role="menuitem">Business profile</Link>
              <div className="ds-menu-label">Theme</div>
              <div className="ds-seg">{(["light", "dark", "system"] as const).map((t) =>
                <a key={t} href={`/api/ui?theme=${t}&to=${encodeURIComponent(here)}`} className={theme === t ? "on" : ""}>{t[0].toUpperCase() + t.slice(1)}</a>)}</div>
              <a href={`/api/ui?mode=classic&to=${encodeURIComponent(here)}`} role="menuitem">Switch to the classic interface</a>
            </div>}
          </div>
        </header>
        {active.subs && <nav className="ds-subnav" aria-label={`${active.label} sections`}>
          {active.subs.map((s) => {
            const on = s.match ? s.match(path, q) : path === s.href.split("?")[0];
            return <Link key={s.href} href={s.href} className={on ? "on" : ""}>{s.label}</Link>;
          })}
        </nav>}
        <main className="ds-content">{children}</main>
      </div>
    </div>
  );
}
