/**
 * The list order: by name ignoring case, with "9." before "10.", then by id,
 * so the list keeps one order on every load.
 */
export function compareEvaluatorsForList(
  left: { name: string; id: string },
  right: { name: string; id: string },
): number {
  const byName = left.name.localeCompare(right.name, "en", { numeric: true, sensitivity: "base" });
  if (byName !== 0) return byName;
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}
