/** A monitor name as the lower-case, dash-joined slug its row stores; "monitor" when empty. */
export function slugifyMonitorName(value: string): string {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "monitor"
  );
}
