// Interface switch. The redesigned interface ("v2") is the default since Casey approved it (31 Dec 2026); the classic
// interface stays available as a rollback (Settings → Appearance, or the account menu). Theme: light, dark or system.
import { cookies } from "next/headers";

export type UiMode = "v2" | "classic";
export type Theme = "light" | "dark" | "system";

export async function uiMode(): Promise<UiMode> {
  return (await cookies()).get("as_ui")?.value === "classic" ? "classic" : "v2";
}
export async function uiTheme(): Promise<Theme> {
  const t = (await cookies()).get("as_theme")?.value;
  return t === "dark" || t === "light" ? t : "system";
}
export async function isV2(): Promise<boolean> { return (await uiMode()) === "v2"; }
