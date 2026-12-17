"use client";
/** Ticks or clears every photo checkbox currently shown (after filtering). */
export function SelectAll() {
  const set = (on: boolean) => document.querySelectorAll<HTMLInputElement>("input[name=photo]:not(:disabled)").forEach((c) => { c.checked = on; });
  return <span className="small"><button type="button" onClick={() => set(true)}>Select all shown</button> <button type="button" onClick={() => set(false)}>Clear</button></span>;
}
