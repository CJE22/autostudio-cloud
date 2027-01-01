import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import "./ds.css";
import { Nav } from "./nav";
import { Shell } from "./shell";
import { dbMode } from "@/lib/env";
import { uiMode, uiTheme } from "@/lib/ui-mode";

export const metadata: Metadata = { title: "AutoStudio Cloud", description: "Automotive digital merchandising" };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  if ((await uiMode()) === "v2") {
    const theme = await uiTheme();
    const { db } = await import("@/lib/db");
    const { getSetting, DEFAULT_BUSINESS } = await import("@/lib/sales");
    const d = await db();
    const unread = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM notifications WHERE read_at IS NULL"))[0]?.n ?? 0);
    const attention = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM notifications WHERE read_at IS NULL AND level IN ('attention', 'problem')"))[0]?.n ?? 0);
    const biz = await getSetting(d, "business", DEFAULT_BUSINESS);
    return (
      <html lang="en" data-ui="v2" data-theme={theme}>
        <body>
          <Shell unread={unread} attention={attention} account={{ name: biz.your_name || "Your name", business: biz.business_name || "Business profile not set" }} theme={theme}
            db={dbMode() === "postgres" ? "Supabase" : "This PC"}>{children}</Shell>
        </body>
      </html>
    );
  }
  return (
    <html lang="en">
      <body>
        <div className="shell">
          <aside className="side">
            <div className="logo">AutoStudio Cloud<small>Dealer merchandising</small></div>
            <Nav />
            <a href="/api/ui?mode=v2" className="small" style={{ display: "block", padding: "10px 10px 0", color: "#8b96a8" }}>Switch back to the new interface →</a>
            <div className="env">{dbMode() === "postgres" ? "Database: Supabase" : "Database: local (this PC)"}</div>
          </aside>
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
}
