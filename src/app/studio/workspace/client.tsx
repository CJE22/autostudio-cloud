"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/** ← / → move through the gallery; A approves the current photo (only when nothing else has focus). */
export function Keys({ prev, next, full }: { prev?: string; next?: string; full?: string }) {
  const r = useRouter();
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "ArrowLeft" && prev) r.push(prev);
      if (e.key === "ArrowRight" && next) r.push(next);
      // A / C / R decide the current photo exactly like the buttons (every approval rule still applies)
      const verdict = ({ a: "acceptable", c: "needs_correction", r: "unacceptable" } as Record<string, string>)[e.key.toLowerCase()];
      if (verdict) { const b = document.querySelector<HTMLButtonElement>(`#sw-review button[value="${verdict}"]`); if (b) { e.preventDefault(); b.click(); } }
      if (e.key.toLowerCase() === "f" && full) window.open(full, "_blank", "noopener");
    };
    window.addEventListener("keydown", on); return () => window.removeEventListener("keydown", on);
  }, [prev, next, full, r]);
  return null;
}

/** Keeps the selected thumbnail in view in the filmstrip. */
export function StripFocus() {
  useEffect(() => {
    // scroll only the filmstrip, never the page
    const strip = document.querySelector<HTMLElement>(".sw-strip"), on = strip?.querySelector<HTMLElement>("a.on");
    if (strip && on) strip.scrollLeft = on.offsetLeft - strip.clientWidth / 2 + on.clientWidth / 2;
  }, []);
  return null;
}

/** Original vs edited. Aligned results (the vehicle in the same place) get a slider; others a toggle. */
export function View({ original, edited, aligned, frame, ow, oh, boxes = [] }: { original: string; edited: string | null; aligned: boolean;
  frame?: { ox: number; oy: number; W: number; H: number } | null; ow: number; oh: number; boxes?: number[][] }) {
  const marks = (show: boolean) => show ? boxes.map((b, k) => <span key={k} className="sw-box-flag" title="Marked by the automatic check"
    style={{ left: `${b[0] * 100}%`, top: `${b[1] * 100}%`, width: `${(b[2] - b[0]) * 100}%`, height: `${(b[3] - b[1]) * 100}%` }} />) : null;
  const [mode, setMode] = useState<"edited" | "original" | "compare">(edited ? (aligned ? "compare" : "edited") : "original");
  const [pos, setPos] = useState(50);
  const box = useRef<HTMLDivElement>(null);
  const drag = (clientX: number) => { const b = box.current?.getBoundingClientRect(); if (b) setPos(Math.min(100, Math.max(0, ((clientX - b.left) / b.width) * 100))); };
  const W = frame?.W ?? ow, H = frame?.H ?? oh;
  return (
    <div>
      <div className="sw-viewbar">
        {edited && <div className="ds-seg sw-seg">{(aligned ? ["compare", "edited", "original"] as const : ["edited", "original"] as const).map((m) =>
          <a key={m} href="#" onClick={(e) => { e.preventDefault(); setMode(m); }} className={mode === m ? "on" : ""}>{m === "compare" ? "Compare" : m === "edited" ? "Edited" : "Original"}</a>)}</div>}
      </div>
      <div className="sw-view">
        {mode === "compare" && edited && frame ? (
          <div ref={box} className="sw-cmp" style={{ aspectRatio: `${W} / ${H}` }}
            onMouseMove={(e) => e.buttons === 1 && drag(e.clientX)} onMouseDown={(e) => drag(e.clientX)} onTouchMove={(e) => drag(e.touches[0].clientX)}>
            <img loading="lazy" decoding="async" src={edited} alt="Edited" className="sw-abs" />
            <div className="sw-abs" style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}>
              <img loading="lazy" decoding="async" src={original} alt="Original" style={{ position: "absolute", left: `${(-frame.ox / W) * 100}%`, top: `${(-frame.oy / H) * 100}%`, width: `${(ow / W) * 100}%`, height: `${(oh / H) * 100}%` }} />
            </div>
            <div className="sw-handle" style={{ left: `${pos}%` }}><span /></div>
            <span className="sw-tag l">Original</span><span className="sw-tag r">Edited</span>
            {marks(true)}
          </div>
        ) : <div style={{ position: "relative" }}><img loading="lazy" decoding="async" className="sw-single" src={mode === "original" || !edited ? original : edited} alt={mode === "original" ? "Original" : "Edited"} style={{ display: "block" }} />{marks(mode !== "original" && !!edited)}</div>}
      </div>
    </div>
  );
}
