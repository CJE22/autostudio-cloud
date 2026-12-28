// Interface preview switch. The redesigned interface ("v2") is opt-in by cookie until you approve it; the classic
// interface stays the default and untouched. Theme: light, dark or system.
import { cookies } from "next/headers";

export type UiMode = "v2" | "classic";
export type Theme = "light" | "dark" | "system";

export async function uiMode(): Promise<UiMode> {
  return (await cookies()).get("as_ui")?.value === "v2" ? "v2" : "classic";
}
export async function uiTheme(): Promise<Theme> {
  const t = (await cookies()).get("as_theme")?.value;
  return t === "dark" || t === "light" ? t : "system";
}
export async function isV2(): Promise<boolean> { return (await uiMode()) === "v2"; }
