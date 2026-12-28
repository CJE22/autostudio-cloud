"use client";
import { useState } from "react";

/** Before/after slider. The original is positioned exactly where it sits inside the studio frame, so both line up. */
export type Box = { box: [number, number, number, number]; label: string; tone: "bad" | "warn" };
/** boxes: regions to look at, as fractions of the ORIGINAL photo; drawn on both sides so you can compare them directly. */
export function Compare({ original, result, frame, ow, oh, boxes = [] }: { original: string; result: string;
  frame: { ox: number; oy: number; W: number; H: number }; ow: number; oh: number; boxes?: Box[] }) {
  const [pos, setPos] = useState(50);
  const left = (-frame.ox / frame.W) * 100, top = (-frame.oy / frame.H) * 100;
  const width = (ow / frame.W) * 100, height = (oh / frame.H) * 100;
  return (
    <div>
      <div style={{ position: "relative", width: "100%", aspectRatio: `${frame.W} / ${frame.H}`, overflow: "hidden", background: "#e9ecf0", borderRadius: 8 }}>
        <img loading="lazy" decoding="async" src={result} alt="Studio result" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
        <div style={{ position: "absolute", inset: 0, clipPath: `inset(0 ${100 - pos}% 0 0)`, background: "#e9ecf0" }}>
          <img loading="lazy" decoding="async" src={original} alt="Original" style={{ position: "absolute", left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` }} />
        </div>
        {boxes.map((b, i) => <div key={i} title={b.label} style={{ position: "absolute", border: `2px solid ${b.tone === "bad" ? "#e03131" : "#f59f00"}`, borderRadius: 4, pointerEvents: "none",
          left: `${((b.box[0] * ow - frame.ox) / frame.W) * 100}%`, top: `${((b.box[1] * oh - frame.oy) / frame.H) * 100}%`,
          width: `${(((b.box[2] - b.box[0]) * ow) / frame.W) * 100}%`, height: `${(((b.box[3] - b.box[1]) * oh) / frame.H) * 100}%` }}>
          <span style={{ position: "absolute", top: -18, left: 0, fontSize: 11, background: b.tone === "bad" ? "#e03131" : "#f59f00", color: "#fff", padding: "0 4px", borderRadius: 3, whiteSpace: "nowrap" }}>{i + 1}</span></div>)}
        <div style={{ position: "absolute", top: 0, bottom: 0, left: `${pos}%`, width: 2, background: "#fff", boxShadow: "0 0 0 1px rgba(0,0,0,.3)" }} />
        <span className="badge" style={{ position: "absolute", left: 8, top: 8 }}>Original</span>
        <span className="badge" style={{ position: "absolute", right: 8, top: 8 }}>Studio</span>
      </div>
      <input type="range" min={0} max={100} value={pos} onChange={(e) => setPos(Number(e.target.value))} style={{ width: "100%" }} aria-label="Compare original and result" />
    </div>
  );
}
