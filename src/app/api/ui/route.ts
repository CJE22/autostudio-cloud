// Switches the interface preview (v2 / classic) and the theme; local cookies only, nothing else changes.
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const u = new URL(req.url);
  const mode = u.searchParams.get("mode"), theme = u.searchParams.get("theme");
  const to = u.searchParams.get("to") ?? "/";
  const res = NextResponse.redirect(new URL(to.startsWith("/") && !to.startsWith("//") ? to : "/", u.origin));
  const opts = { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" as const };
  if (mode === "v2" || mode === "classic") res.cookies.set("as_ui", mode, opts);
  if (theme === "light" || theme === "dark" || theme === "system") res.cookies.set("as_theme", theme, opts);
  return res;
}
