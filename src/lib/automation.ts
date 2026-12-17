// Automation switches. A switch can only be turned on once the phase that builds it is finished and tested.
export const BUILT_PHASE = 1;
export const AUTOMATIONS: { key: string; label: string; phase: number }[] = [
  { key: "discovery", label: "Automatic dealership discovery", phase: 4 },
  { key: "sales_packages", label: "Prepare sales packages when I save a dealership", phase: 5 },
  { key: "follow_up_reminders", label: "Follow-up reminders", phase: 5 },
  { key: "photo_processing", label: "Process authorized photos automatically", phase: 6 },
];
export function allowedAutomation(requested: Record<string, boolean>): Record<string, boolean> {
  return Object.fromEntries(AUTOMATIONS.map((a) => [a.key, a.phase <= BUILT_PHASE && !!requested[a.key]]));
}
