// Notifications: everything AutoStudio flagged for you, newest first.
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { Page } from "../ui";

export const dynamic = "force-dynamic";

async function markAllRead() {
  "use server";
  await (await db()).query("UPDATE notifications SET read_at = now() WHERE read_at IS NULL");
  revalidatePath("/notifications"); revalidatePath("/");
}

export default async function Notifications() {
  const rows = await (await db()).query<{ id: number; level: string; title: string; body: string | null; link: string | null; read_at: string | null; created_at: string }>(
    "SELECT id, level, title, body, link, read_at, created_at FROM notifications ORDER BY created_at DESC LIMIT 100");
  const unread = rows.filter((r) => !r.read_at).length;
  return (
    <Page title="Notifications" sub={unread ? `${unread} unread` : "You're up to date."}>
      {unread > 0 && <form action={markAllRead} style={{ marginBottom: 14 }}><button>Mark all as read</button></form>}
      <section className="ds-panel"><ul className="ds-rows">
        {rows.length ? rows.map((n) => (
          <li key={n.id} style={{ opacity: n.read_at ? .6 : 1 }}>
            <span className={`ds-dot-s ${n.level === "problem" ? "bad" : n.level === "attention" ? "warn" : ""}`} />
            <span className="ds-row-main">{n.link ? <Link href={n.link}><b>{n.title}</b></Link> : <b>{n.title}</b>}{n.body && <span className="ds-row-sub">{n.body}</span>}</span>
            <span className="ds-row-end">{new Date(n.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
          </li>)) : <li className="ds-empty">No notifications.</li>}
      </ul></section>
    </Page>
  );
}
