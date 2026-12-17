import { clientsData } from "@/lib/data";
import { Badge, Card, Empty, NotYet, Page } from "../ui";

const SCOPE_LABEL: Record<string, string> = {
  automated_access: "Retrieve photos", photos: "Edit photos", branding: "Branding", ongoing: "Ongoing work",
  external_ai: "External AI", publishing: "Publishing",
};

export default async function Clients() {
  const list = await clientsData();
  return (
    <Page title="Clients" sub="Customer profiles, agreements, photo permissions and service history.">
      <Card>
        {list.length ? (
          <table>
            <thead><tr><th>Client</th><th>Status</th><th>Recorded permissions</th></tr></thead>
            <tbody>{list.map((c) => (
              <tr key={c.id}><td>{c.name}</td><td><Badge>{c.status}</Badge></td>
                <td>{c.permissions.length ? c.permissions.map((p) => <Badge key={p} tone="ok">{SCOPE_LABEL[p] ?? p}</Badge>) : <span className="muted small">None recorded</span>}</td></tr>))}</tbody>
          </table>
        ) : <Empty>No clients yet.</Empty>}
        <p className="small muted">A photo can only be sent to an outside AI service when the client&apos;s &quot;External AI&quot; permission is recorded with evidence.</p>
        <NotYet phase={6}>onboarding, agreements, inventory import, branding preferences, delivery history and recurring service</NotYet>
      </Card>
    </Page>
  );
}
