import { dealershipsByStage } from "@/lib/data";
import { decideDealership } from "../actions";
import { Badge, Card, Empty, NotYet, Page } from "../ui";

export default async function Discover() {
  const list = await dealershipsByStage(["qualified", "discovered"]);
  return (
    <Page title="Discover" sub="Independent used-car dealerships that could use better photography, with the reasons each was recommended.">
      <Card>
        {list.length ? (
          <table>
            <thead><tr><th>Dealership</th><th>Location</th><th>Score</th><th>Why recommended</th><th /></tr></thead>
            <tbody>{list.map((d) => (
              <tr key={d.id}>
                <td>{d.name}{d.website && <div className="small"><a href={d.website} target="_blank" rel="noreferrer noopener">{d.website}</a></div>}</td>
                <td>{[d.city, d.state].filter(Boolean).join(", ")}</td>
                <td>{d.score ?? "-"}</td>
                <td className="small">{(d.recommendation.reasons ?? []).join(" · ") || <span className="muted">No evidence recorded</span>}</td>
                <td><div className="row">
                  <form action={decideDealership}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="decision" value="saved" /><button className="primary">Save</button></form>
                  <form action={decideDealership}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="decision" value="rejected" /><button>Reject</button></form>
                </div></td>
              </tr>))}</tbody>
          </table>
        ) : <Empty>No dealerships to review. Discovery will add qualified dealerships here automatically once it is built and switched on.</Empty>}
        <p className="small muted">Save and Reject work now: each decision is stored with the dealership and will train the recommendations. <Badge>{list.length} shown</Badge></p>
        <NotYet phase={4}>automatic nationwide research, verification, duplicate checks across sources and learning from your decisions</NotYet>
      </Card>
    </Page>
  );
}
