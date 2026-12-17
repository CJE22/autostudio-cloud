import { db } from "@/lib/db";
import { Card, Empty, NotYet, Page } from "../ui";

export default async function Portfolio() {
  const items = await (await db()).query<{ id: string; caption: string | null; published: boolean }>(
    "SELECT id, caption, published FROM portfolio_items ORDER BY position, created_at");
  return (
    <Page title="Portfolio" sub="A small set of excellent, genuine before-and-after examples you reuse in every sales conversation.">
      <Card>
        {items.length ? <ul className="plain">{items.map((i) => <li key={i.id}>{i.caption ?? "Untitled example"}</li>)}</ul>
          : <Empty>No examples yet. Only approved, genuine results from authorized photos can be added.</Empty>}
        <NotYet phase={5}>choosing examples from approved Studio results and building the shareable portfolio</NotYet>
      </Card>
    </Page>
  );
}
