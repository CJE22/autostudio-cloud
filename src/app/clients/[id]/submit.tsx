"use client";
import { useFormStatus } from "react-dom";
/** A submit button that is disabled while its form is being sent, so it cannot be pressed twice. */
export function Submit({ children, pendingText }: { children: React.ReactNode; pendingText?: string }) {
  const { pending } = useFormStatus();
  return <button disabled={pending} aria-busy={pending}>{pending ? pendingText ?? "Saving…" : children}</button>;
}
