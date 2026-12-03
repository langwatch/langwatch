/**
 * The OCSF event body governance hands over and webhook keeps until it is sent: where it names its
 * trace, and the same event without the people in it (ADR-217). Both modules clear one shape.
 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };

/** Where an OCSF event names its trace. */
export const OCSF_BODY_TRACE_ID_PATH = ["unmapped", "langwatch", "trace_id"] as const;

/** A LangWatch extension omits what it does not know, so a cleared user is left out. */
const USER_KEYS: readonly string[] = ["end_user_uid", "impersonated_user_uid"];

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The event with an empty actor and no end user; the same object when it names none. */
export function withoutOcsfUsers(body: JsonObject): JsonObject {
  const { actor, unmapped } = body;
  const langwatch = isObject(unmapped) ? unmapped.langwatch : undefined;
  const namesActor = isObject(actor) && Object.keys(actor).length > 0;
  const cleared = namesActor ? { ...body, actor: {} } : body;
  if (!isObject(unmapped) || !isObject(langwatch)) return cleared;
  if (!USER_KEYS.some((key) => key in langwatch)) return cleared;
  const withoutUsers = Object.fromEntries(
    Object.entries(langwatch).filter(([key]) => !USER_KEYS.includes(key)),
  );
  return { ...cleared, unmapped: { ...unmapped, langwatch: withoutUsers } };
}
