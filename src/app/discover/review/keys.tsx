"use client";
import { useEffect } from "react";
/** Keyboard shortcuts for Visual Review: 1-4 photography class, S save, M maybe, P pass. */
export default function Keys() {
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" && (e.target as HTMLInputElement).type === "text") return;
      const form = document.getElementById("vr") as HTMLFormElement | null; if (!form) return;
      const radios = form.querySelectorAll<HTMLInputElement>("input[name=photo_class]");
      if (["1", "2", "3", "4"].includes(e.key)) { radios[Number(e.key) - 1]?.click(); return; }
      const k = { s: "save", m: "maybe", p: "pass" }[e.key.toLowerCase()];
      if (k) { const b = form.querySelector<HTMLButtonElement>(`button[value=${k}]`); if (b) form.requestSubmit(b); }
    };
    window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f);
  }, []);
  return null;
}
