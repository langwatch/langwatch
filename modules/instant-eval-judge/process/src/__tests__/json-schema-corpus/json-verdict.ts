/**
 * What the verdict field of an answer says, to compare with what the backend said directly.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

export function verdictOfJson({
  json,
  verdictField,
}: {
  json: unknown;
  verdictField: string;
}): unknown {
  return typeof json === "object" && json !== null && Object.hasOwn(json, verdictField)
    ? (json as Record<string, unknown>)[verdictField]
    : undefined;
}
