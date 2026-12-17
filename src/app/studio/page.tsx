import { studioData } from "@/lib/data";
import { Card, NotYet, Page } from "../ui";

export default async function Studio() {
  const s = await studioData();
  const total = Object.values(s.photos).reduce((a, b) => a + b, 0);
  return (
    <Page title="Studio" sub="Authorized photos, processing, quality control and approval.">
      <div className="grid">
        <Card title="Photos"><div className="stat">{total}</div>
          <p className="muted small">{Object.entries(s.photos).map(([k, v]) => `${v} ${k.replace(/_/g, " ")}`).join(" · ") || "None uploaded"}</p></Card>
        <Card title="Awaiting your approval"><div className="stat">{s.awaitingReview}</div>
          <p className="muted small">Nothing is delivered to a client without your approval.</p></Card>
        <Card title="Background library"><div className="stat">{s.backgrounds}</div>
          <p className="muted small">Active studio backgrounds.</p></Card>
      </div>
      <div style={{ marginTop: 16 }}>
        <Card title="Rules every result must follow">
          <ul>
            <li>The vehicle is never regenerated or retouched: paint, wheels, badges, mirrors, accessories and damage stay exactly as photographed.</li>
            <li>Originals are stored once and never overwritten; every edit is a separate file.</li>
            <li>Branding is a separate layer and never covers the vehicle.</li>
            <li>Uncertain results are flagged for you instead of approved. Sandbox (watermarked) results can never be delivered.</li>
          </ul>
          <NotYet phase={2}>uploads, vehicle grouping and Photoroom sandbox processing with deterministic pixel checks</NotYet>
        </Card>
      </div>
    </Page>
  );
}
