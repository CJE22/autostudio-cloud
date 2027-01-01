// Testing: the technical and experimental photography tools, kept out of everyday work.
import Link from "next/link";

export default function Testing() {
  const T: [string, string, string][] = [
    ["/studio/concepts", "Showroom concept test", "The six approved showroom concepts on the same photos, next to the earlier results, with full-resolution comparisons."],
    ["/studio/autoscene", "All galleries (technical view)", "Every gallery with all its test runs, environments in development and detailed measurements."],
    ["/studio?tools=1", "Photo library and batches", "All uploaded photos, free photo checks, Photoroom batches and shadow styles."],
    ["/studio/collections", "Collection tests", "Paid and sandbox test runs of each collection, learned rules and their history (AutoLearn)."],
    ["/studio/report", "Quality report", "Automatic checks across all results: outlines, kept objects, background vehicles."],
    ["/studio/classify", "Photo types", "Exterior, interior and detail classification, and corrections you made."],
    ["/studio/profiles", "Processing profiles", "Versions of the processing settings and how each was tested."],
    ["/studio/galleries?tools=1", "Complete vehicle sets", "Every angle of one vehicle side by side, inventory triage and validation sets."],
    ["/studio/simple", "Background removal (classic)", "The earlier background-removal workflow with fixed studio backgrounds."],
    ["/portfolio?collection=1", "Experimental collections", "Gray studio, white booth, outdoor lot and landscape: not offered to clients."],
  ];
  return (
    <>
      <p className="small"><Link href="/settings?tab=system">← Advanced settings</Link></p>
      <div className="ds-head"><div><h1>Studio testing tools</h1><p>Technical and experimental photography tools, part of Advanced settings. You do not need these for everyday work. Everything here keeps the same safeguards; nothing here is delivered to a dealership.</p></div></div>
      <div className="ds-tiles">{T.map(([h, t, s]) => <Link key={h} className="ds-tile" href={h}><b>{t}</b><span>{s}</span></Link>)}</div>
    </>
  );
}
