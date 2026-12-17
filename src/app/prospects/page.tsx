import { dealershipsByStage } from "@/lib/data";
import { decideDealership } from "../actions";
import { Badge, Card, Empty, NotYet, Page } from "../ui";

const KINDS = 6; // business info, photo analysis, phone script, pricing, follow-up email, objection responses

export default async function Prospects() {
  const list = await dealershipsByStage(["saved", "contacted", "interested", "awaiting_permission", "demo_sent", "negotiating"]);
  return (
    <Page title="Prospects" sub="Dealerships you saved, with their sales package and follow-ups.">
      <Card>
        {list.length ? (
          <table>
            <thead><tr><th>Dealership</th><th>Stage</th><th>Sales package</th><th /></tr></thead>
            <tbody>{list.map((d) => (
              <tr key={d.id}>
                <td>{d.name}<div className="muted small">{[d.city, d.state].filter(Boolean).join(", ")}</div></td>
                <td><Badge>{d.stage.replace(/_/g, " ")}</Badge></td>
                <td>{d.materials === KINDS ? <Badge tone="ok">ready</Badge> : <Badge tone="warn">{d.materials}/{KINDS} prepared</Badge>}</td>
                <td><form action={decideDealership}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="decision" value="restored" /><button>Move back to Discover</button></form></td>
              </tr>))}</tbody>
          </table>
        ) : <Empty>No saved dealerships yet. Save one in Discover and it appears here.</Empty>}
        <NotYet phase={5}>automatic preparation of verified contacts, photo analysis, phone script, pricing proposal, follow-up email and objection responses</NotYet>
      </Card>
    </Page>
  );
}
