/**
 * What a kept delivery says about the caller's end user, and the same delivery without it
 * (ADR-217). Ids, amounts, trace ids and the key owner stay, so a delivery not sent yet still
 * bills. Each answers the value it was given when that holds nothing to clear.
 */
import type { JsonValue } from "@langwatch/eventing";
import { OCSF_BODY_TRACE_ID_PATH, withoutOcsfUsers } from "@langwatch/webhook-contract";

type JsonObject = { [key: string]: JsonValue };

/** The requests and traces one project's erasure names. */
interface ErasedRequests {
  projectId: string;
  traceIds: ReadonlySet<string>;
  gatewayRequestIds: ReadonlySet<string>;
}

/** Where a delivery request's event names its trace. */
export const SPEND_DELIVERY_TRACE_ID_PATH = ["spend", "data", "trace_id"] as const;

/** Where a request's state, or its `deliver` intent, names its trace. */
export const REQUEST_TRACE_ID_PATHS: readonly (readonly string[])[] = [
  ["attribution", "trace_id"],
  ["pendingOutcome", "attribution", "trace_id"],
];

/** A shorter custom trace id can appear in an answer that is about something else. */
const MIN_TRACE_ID_LENGTH_IN_ANSWERS = 16;

/** The ids an answer is searched for: a receiver may repeat the delivery it was sent. */
export function idsNamedInAnswers({
  traceIds,
  gatewayRequestIds,
}: {
  traceIds: readonly string[];
  gatewayRequestIds: readonly string[];
}): string[] {
  const distinctive = traceIds.filter(({ length }) => length >= MIN_TRACE_ID_LENGTH_IN_ANSWERS);
  return [...new Set([...distinctive, ...gatewayRequestIds])];
}

/** Where an envelope names its trace or request: a spend envelope's body, and an OCSF event's. */
const ENVELOPE_PATHS = [
  ["data", "trace_id"],
  ["data", "gateway_request_id"],
  ["data", ...OCSF_BODY_TRACE_ID_PATH],
];

/** The same in an endpoint's buffer and in its `sendBatch` intents. */
export const ENDPOINT_ENVELOPE_PATHS: readonly (readonly string[])[] = [
  ...ENVELOPE_PATHS.map((path) => ["pending", "*", "envelope", ...path]),
  ...ENVELOPE_PATHS.map((path) => ["envelopes", "*", ...path]),
];

const CLEARED_ATTRIBUTION: JsonObject = { end_user_id: "", labels: [], metadata: "" };
const CLEARED_SPEND_ENVELOPE: JsonObject = { end_user_id: null, labels: [], metadata: {} };

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The object with those of these keys it has replaced. */
function withCleared(value: JsonObject, cleared: JsonObject): JsonObject {
  const held = Object.entries(cleared).filter(
    ([key, empty]) => key in value && JSON.stringify(value[key]) !== JSON.stringify(empty),
  );
  return held.length === 0 ? value : { ...value, ...Object.fromEntries(held) };
}

/** The object with the object at `key` rewritten. */
function withRewritten(
  value: JsonObject,
  key: string,
  rewrite: (child: JsonObject) => JsonObject,
): JsonObject {
  const child = value[key];
  if (!isObject(child)) return value;
  const rewritten = rewrite(child);
  return rewritten === child ? value : { ...value, [key]: rewritten };
}

function clearAttributionOf(value: JsonObject): JsonObject {
  return withRewritten(value, "attribution", (attribution) =>
    withCleared(attribution, CLEARED_ATTRIBUTION),
  );
}

/** A request's state or `deliver` payload without its caller. */
export function clearRequestCallerData(persisted: JsonValue): JsonValue {
  if (!isObject(persisted)) return persisted;
  return withRewritten(clearAttributionOf(persisted), "pendingOutcome", clearAttributionOf);
}

function isErasedSpend(data: JsonObject, erased: ErasedRequests): boolean {
  if (data.project_id !== erased.projectId) return false;
  const { trace_id: traceId, gateway_request_id: requestId } = data;
  return (
    (typeof traceId === "string" && erased.traceIds.has(traceId)) ||
    (typeof requestId === "string" && erased.gatewayRequestIds.has(requestId))
  );
}

/** An OCSF event names a project only when it was built from that project's trace. */
function isErasedOcsfEvent(langwatch: JsonObject, erased: ErasedRequests): boolean {
  const { trace_id: traceId, project_id: projectId } = langwatch;
  if (typeof traceId !== "string" || !erased.traceIds.has(traceId)) return false;
  return projectId === undefined || projectId === erased.projectId;
}

function clearOcsfEvent(data: JsonObject, erased: ErasedRequests): JsonObject {
  const langwatch = isObject(data.unmapped) ? data.unmapped.langwatch : undefined;
  if (!isObject(langwatch) || !isErasedOcsfEvent(langwatch, erased)) return data;
  return withoutOcsfUsers(data);
}

function clearEnvelope(envelope: JsonObject, erased: ErasedRequests): JsonObject {
  return withRewritten(envelope, "data", (data) =>
    isErasedSpend(data, erased)
      ? withCleared(data, CLEARED_SPEND_ENVELOPE)
      : clearOcsfEvent(data, erased),
  );
}

function clearItems(
  value: JsonObject,
  key: string,
  clear: (item: JsonObject) => JsonObject,
): JsonObject {
  const items = value[key];
  if (!Array.isArray(items)) return value;
  const cleared = items.map((item) => (isObject(item) ? clear(item) : item));
  return cleared.every((item, index) => item === items[index])
    ? value
    : { ...value, [key]: cleared };
}

/** An endpoint's buffer or `sendBatch` payload without the erased requests' callers. */
export function clearEndpointCallerData({
  persisted,
  erased,
}: {
  persisted: JsonValue;
  erased: ErasedRequests;
}): JsonValue {
  if (!isObject(persisted)) return persisted;
  const buffered = clearItems(persisted, "pending", (entry) =>
    withRewritten(entry, "envelope", (envelope) => clearEnvelope(envelope, erased)),
  );
  return clearItems(buffered, "envelopes", (envelope) => clearEnvelope(envelope, erased));
}
