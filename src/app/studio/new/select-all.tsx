"use client";
/** "Select the entire inventory": ticks or clears every vehicle. */
export function AllVehicles({ n }: { n: number }) {
  return <p className="small"><label><input type="checkbox" onChange={(e) => document.querySelectorAll<HTMLInputElement>("input[name=g]").forEach((c) => { c.checked = e.target.checked; })} /> <b>Select the entire inventory</b> ({n} vehicle{n === 1 ? "" : "s"})</label></p>;
}
