import { CHAT_ARRAY_KEYS } from "@langwatch/data-privacy-contract";

/** One part of a conversation spelled out an attribute at a time: `<list>.<n>.<field>`. */
const TURN_FIELD = /^(.*?)\.(\d+)\.(.+)$/s;
const ROLE_FIELD = /^(?:message\.)?role$/;
const TOOL_CALL_FIELD =
  /^(?:message\.)?(?:tool_calls|function_call(?:_name|_arguments_json)?)(?:\.|$)/;

type IsChatArrayKey = (key: string) => boolean;

/** The turn a key belongs to and its part of it; both empty for any other key. */
function turnFieldOf({ key, isChatArrayKey }: { key: unknown; isChatArrayKey: IsChatArrayKey }): {
  turn: string;
  field: string;
} {
  const [, list, index, field] = (typeof key === "string" && TURN_FIELD.exec(key)) || [];
  if (list === undefined || field === undefined || !isChatArrayKey(list)) {
    return { turn: "", field: "" };
  }

  return { turn: `${list}.${index}`, field };
}

/**
 * Tells which attributes belong to a turn whose role is dropped, or to a dropped tool call, when a
 * conversation is spread over numbered attributes such as `gen_ai.prompt.0.content`.
 */
export function indexedTurnMatcher({
  attributes,
  roles,
  stripToolCalls,
  isChatArrayKey = (key) => CHAT_ARRAY_KEYS.has(key),
}: {
  attributes: readonly { key?: unknown; value?: unknown }[];
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
  isChatArrayKey?: IsChatArrayKey;
}): (key: string) => boolean {
  if (roles.size === 0 && !stripToolCalls) return () => false;
  const droppedTurns = new Set<string>();
  for (const { key, value } of attributes) {
    const part = turnFieldOf({ key, isChatArrayKey });
    const role = (value as { stringValue?: unknown } | null | undefined)?.stringValue;
    if (ROLE_FIELD.test(part.field) && typeof role === "string" && roles.has(role)) {
      droppedTurns.add(part.turn);
    }
  }

  return (key) => {
    const part = turnFieldOf({ key, isChatArrayKey });
    return droppedTurns.has(part.turn) || (stripToolCalls && TOOL_CALL_FIELD.test(part.field));
  };
}
