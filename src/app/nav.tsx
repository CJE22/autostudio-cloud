"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  ["/", "Home"], ["/discover", "Discover"], ["/prospects", "Prospects"], ["/portfolio", "Portfolio"],
  ["/studio/simple", "Studio"], ["/clients", "Clients"], ["/business", "Business"], ["/settings", "Settings"],
] as const;

export function Nav() {
  const path = usePathname();
  return (
    <nav>
      {LINKS.map(([href, label]) => (
        <Link key={href} href={href} className={(href === "/" ? path === "/" : path.startsWith(href.replace("/simple", ""))) ? "active" : ""}>{label}</Link>
      ))}
    </nav>
  );
}
