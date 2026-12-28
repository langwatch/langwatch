import { isCodingAgentLog, isCodingAgentRecord } from "@langwatch/coding-agent-contract";
import {
  CONTENT_KEY_CATALOG,
  type ContentCategory,
  type DroppedFieldFilter,
  type StoredFieldGroup,
  type StoredFieldVerdict,
} from "@langwatch/data-privacy-contract";

import {
  AGENT_METRIC_TEXT_KEYS,
  logContentDrop,
  logContentPlaces,
} from "./log-content-keys.rules.ts";

type Dropped = ReadonlySet<ContentCategory>;

/** A metric's error text can quote anything sent, but holds no system prompt of its own. */
function dropsMetricText(dropped: Dropped): boolean {
  return dropped.has("input") || dropped.has("output") || dropped.has("tools");
}

function catalogFieldsOf(dropped: Dropped): string[] {
  return [...dropped].flatMap((category) => CONTENT_KEY_CATALOG[category]);
}

/** A plain `input` or `output` on a record without AI content is the application's own field. */
function droppedFieldsOf({ dropped, isAi }: { dropped: Dropped; isAi: boolean }): string[] {
  return catalogFieldsOf(dropped).filter((field) => isAi || field.includes("."));
}

/** The raw body field, when the rule removes it whole or down to its metadata. */
function rawBodyFieldsOf(kinds: readonly ("request" | "response")[], dropped: Dropped): string[] {
  const isDropped = kinds.some((kind) => dropped.has(kind === "request" ? "input" : "output"));
  return isDropped ? ["body"] : [];
}

/** The field names to look stored records up by; `judgeStoredGroup` decides what each means. */
export function droppedFieldFilterOf(dropped: Dropped): DroppedFieldFilter {
  const catalog = catalogFieldsOf(dropped);
  const places = logContentPlaces(dropped);
  return {
    logFields: [...new Set([...catalog, ...places.fields])],
    metricFields: [...catalog, ...(dropsMetricText(dropped) ? AGENT_METRIC_TEXT_KEYS : [])],
    bodyEvents: places.bodyEvents,
    bodyScopes: places.bodyScopes,
  };
}

/** Whether the drop at ingest would remove a field this group holds, and who sent it. */
export function judgeStoredGroup({
  group,
  dropped,
}: {
  group: StoredFieldGroup;
  dropped: Dropped;
}): StoredFieldVerdict {
  const { signal, scopeName, recordName } = group;
  const holds = (fields: Iterable<string>) =>
    [...fields].some((field) => group.fieldNames.includes(field));
  if (signal === "metric") {
    const isAgent = isCodingAgentRecord({ scopeName, recordName });
    const text = isAgent && dropsMetricText(dropped) ? AGENT_METRIC_TEXT_KEYS : [];
    if (!holds([...droppedFieldsOf({ dropped, isAi: isAgent }), ...text])) return "none";
    return isAgent ? "coding_agent" : "other_app";
  }
  const isAgent = isCodingAgentLog({ scopeName, eventName: recordName });
  const drop = logContentDrop({ scopeName, eventNames: [recordName], dropped });
  const catalog = droppedFieldsOf({ dropped, isAi: drop.holdsAiContent });
  const rawBody = rawBodyFieldsOf(drop.rawBodies, dropped);
  // An agent's body is usually the event's own name, and telling them apart would read the text.
  const holdsBody = !isAgent && drop.dropsBody && group.hasBody;
  if (!holdsBody && !holds([...catalog, ...rawBody, ...drop.keys])) return "none";
  return isAgent ? "coding_agent" : "other_app";
}
