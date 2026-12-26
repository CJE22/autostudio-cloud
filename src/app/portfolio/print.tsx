"use client";
/** Saves the presentation as a PDF through the browser's print dialog ("Save as PDF"), so it can be emailed. */
export function PrintButton() {
  return <button className="link" onClick={() => window.print()}>Download as PDF (choose &ldquo;Save as PDF&rdquo;)</button>;
}
