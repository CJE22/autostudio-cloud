"use client";
import { useState } from "react";

/** Before/after slider. The original is positioned exactly where it sits inside the studio frame, so both line up. */
export function Compare({ original, result, frame, ow, oh }: { original: string; result: string;
  frame: { ox: number; oy: number; W: number; H: number }; ow: number; oh: number }) {
  const [pos, setPos] = useState(50);
  const left = (-frame.ox / frame.W) * 100, top = (-frame.oy / frame.H) * 100;
  const width = (ow / frame.W) * 100, height = (oh / frame.H) * 100;
  return (
    <div>
      <div style={{ position: "relative", width: "100%", aspectRatio: `${frame.W} / ${frame.H}`, overflow: "hidden", background: "#e9ecf0", borderRadius: 8 }}>
        <img src={result} alt="Studio result" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />
        <div style={{ position: "absolute", inset: 0, clipPath: `inset(0 ${100 - pos}% 0 0)`, background: "#e9ecf0" }}>
          <img src={original} alt="Original" style={{ position: "absolute", left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` }} />
        </div>
        <div style={{ position: "absolute", top: 0, bottom: 0, left: `${pos}%`, width: 2, background: "#fff", boxShadow: "0 0 0 1px rgba(0,0,0,.3)" }} />
        <span className="badge" style={{ position: "absolute", left: 8, top: 8 }}>Original</span>
        <span className="badge" style={{ position: "absolute", right: 8, top: 8 }}>Studio</span>
      </div>
      <input type="range" min={0} max={100} value={pos} onChange={(e) => setPos(Number(e.target.value))} style={{ width: "100%" }} aria-label="Compare original and result" />
    </div>
  );
}
