import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { Nav } from "./nav";
import { dbMode } from "@/lib/env";

export const metadata: Metadata = { title: "AutoStudio Cloud", description: "Automotive digital merchandising" };
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="shell">
          <aside className="side">
            <div className="logo">AutoStudio Cloud<small>Dealer merchandising</small></div>
            <Nav />
            <div className="env">{dbMode() === "postgres" ? "Database: Supabase" : "Database: local (this PC)"}</div>
          </aside>
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
}
