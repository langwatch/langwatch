import { isAttributeNamespace } from "../../../rules/trace-attribute-redaction.rules.ts";
import type { ConversationSteps } from "./trace-react-steps.rules.ts";
import {
  isFreeOfRoles,
  isFreeOfToolMarks,
  isOfToolKind,
  isRunRecord,
  OFFER_KEYS,
  readConversationSteps,
} from "./trace-tool-mark-scan.rules.ts";
import {
  hasMessageType,
  hideToolTurnsInText,
  isEmpty,
  isRecord,
  isToolCall,
  isToolResult,
  type JsonRecord,
  keepIdentityOnly,
  MAX_DEPTH,
  mayBeSerialised,
  NOT_PLAIN_TEXT,
  openOtlp,
  parseSerialisedString,
  pointsToTool,
  SHAPE_TYPES,
  SPOKEN_ROLES,
  TEXT_TYPES,
  TOOL_CALL_KEYS,
} from "./trace-tool-turn-shapes.rules.ts";

/**
 * What a captured value is known to be where a walk starts. `data`: nothing is known, so all of it
 * is hidden. `value`: a span's own input or output. `content`: what a spoken message holds, text or
 * parts. `words`: a text already named as one.
 */
export type TextPlace = "data" | "value" | "content" | "words";

/**
 * Where a walk stands; a step no table names leads to `data`, which is hidden. `part`: an item of a
 * message's content. `numbered`: OpenInference's `contents.N`. `box`: a container, never text.
 * `speech`: a field named as speech. `answer`: anything in the JSON a model answered with.
 */
type Place =
  | TextPlace
  | "body"
  | "list"
  | "messages"
  | "item"
  | "candidate"
  | "part"
  | "numbered"
  | "box"
  | "speech"
  | "answer";

/** Where a record with a spoken role is a message. */
const MESSAGE_PLACES: ReadonlySet<Place> = new Set(["value", "body", "messages", "item", "box"]);

/** Where a string that is no JSON is known to be text. */
const TEXT_PLACES: ReadonlySet<Place> = new Set([
  "value",
  "content",
  "part",
  "words",
  "speech",
  "answer",
]);

/** Where text is what a message says, so JSON in it is an answer or data and not its shape. */
const SAID_PLACES: ReadonlySet<Place> = new Set(["content", "part", "words"]);

/** Where a hidden item of a list still reads as a message, so the conversation keeps its shape. */
const CONVERSATION_PLACES: ReadonlySet<Place> = new Set([
  "value",
  "body",
  "list",
  "messages",
  "item",
  "candidate",
]);

/**
 * Every named container on the way to a message; `body` is the value itself. The steps no name
 * tells are in {@link placeOfItem} (a list's items), {@link TYPED_VALUE_PLACES} (LangWatch's
 * typed values) and {@link placeOfField} (the content of a message).
 */
const MESSAGE_PATHS: ReadonlyMap<string, Place> = new Map<string, Place>([
  // OpenAI's and Anthropic's requests, Vercel AI's prompt, LangGraph's state
  ["body.messages", "messages"],
  // OpenAI's response, and OpenInference's list of wrapped messages
  ["body.choices", "item"],
  ["item.message", "messages"],
  // Gemini's request and response
  ["body.contents", "messages"],
  ["body.candidates", "candidate"],
  ["candidate.content", "messages"],
]);

/** What LangWatch's own `{ type, value }` holds, by its type; under any other it is hidden. */
const TYPED_VALUE_PLACES: ReadonlyMap<unknown, Place> = new Map<unknown, Place>([
  ["text", "value"],
  ["json", "body"],
  ["chat_messages", "body"],
  ["list", "list"],
]);

/** Fields of a message that hold what it says. */
const MESSAGE_FIELDS: ReadonlyMap<string, Place> = new Map<string, Place>([
  ["content", "content"],
  ["parts", "content"],
  ["contents", "numbered"],
]);

/** Names supported formats give what stands around a conversation. Exact, as any other is data. */
const BOX_KEYS: ReadonlySet<string> = new Set([
  "messages",
  "message",
  "update",
  "data",
  "kwargs",
  "kw",
  "generations",
  "history",
  "chat_history",
  "input_args",
  "query_bundle",
]);

/** Names that say themselves that a person or a model spoke. */
const SPEECH_KEYS: ReadonlySet<string> = new Set([
  "question",
  "prompt",
  "system",
  "instructions",
  "user_msg",
  "answer",
]);

/** Names a tool's argument or result has as well: speech where {@link isSpoken}, else a box. */
const SPEECH_KEYS_IF_SPOKEN: ReadonlySet<string> = new Set([
  "query",
  "query_str",
  "response",
  "input",
  "inputs",
  "output",
  "outputs",
]);

/** The `type` LangChain gives a box around messages, beside `constructor`. */
const BOX_TYPES: ReadonlySet<unknown> = new Set([
  "ChatGeneration",
  "ChatGenerationChunk",
  "LLMResult",
]);

/** Who speaks a message by the `type` LangChain gives it in place of a role. */
const ROLE_BY_LANGCHAIN_TYPE: ReadonlyMap<unknown, string> = new Map<unknown, string>([
  ["human", "user"],
  ["ai", "assistant"],
  ["AIMessageChunk", "assistant"],
  ["system", "system"],
]);

/** That type by the class LangChain's constructor names. */
const LANGCHAIN_TYPE_BY_CLASS: ReadonlyMap<unknown, string> = new Map<unknown, string>([
  ["HumanMessage", "human"],
  ["AIMessage", "ai"],
  ["AIMessageChunk", "ai"],
  ["SystemMessage", "system"],
]);

/** All that our intake writes in a message it wraps around a value that had no role. */
const INTAKE_MESSAGE_KEYS: ReadonlySet<string> = new Set(["role", "content", "finish_reason"]);

/** Who spoke the message around a field. `isSent`: what the customer sent says so. */
interface Speaker {
  role: unknown;
  isSent: boolean;
}

/** What every step of one walk over a captured value carries. */
interface Walk {
  placeholder: string;
  depth: number;
  place: Place;
  isModelStep: boolean;
  /** Asked only where a name decides, as it reads the whole captured value. */
  isFreeOfMarks: () => boolean;
  /** The labelled steps of the whole captured value: a call and its result can be two messages. */
  conversation: () => ConversationSteps;
  /** Whether our intake cannot have written a role here: see {@link isRoleSent}. */
  isBelowIntake: boolean;
  speaker?: Speaker;
}

/** Whether there is evidence that someone spoke here: a model's step, or a role that was sent. */
function isSpoken({ isModelStep, speaker }: Walk): boolean {
  return isModelStep || speaker?.isSent === true;
}

/** The plain text a string opens with; from the first line that is anything else, hidden. */
function showPlainText({
  value,
  walk: { placeholder, conversation },
}: {
  value: string;
  walk: Walk;
}): string {
  const text = hideToolTurnsInText({ value, placeholder, conversation });
  const endAt = text.search(NOT_PLAIN_TEXT);

  return endAt < 0 ? text : `${text.slice(0, text.lastIndexOf("\n", endAt) + 1)}${placeholder}`;
}

const JSON_SPACING: ReadonlySet<string> = new Set([" ", "\t", "\n", "\r"]);

/**
 * Whether a text is this JSON but for the spacing between its tokens. Asked of the text and not
 * of what it parses to, which keeps only the last of two equal keys.
 */
function isSameButSpacing({ value, json }: { value: string; json: string }): boolean {
  if (value === json) return true;
  let at = 0;
  let isInString = false;
  let isEscaped = false;
  for (const char of value) {
    if (!isInString && JSON_SPACING.has(char)) continue;
    if (json.slice(at, at + char.length) !== char) return false;
    at += char.length;
    if (char === '"' && !isEscaped) isInString = !isInString;
    isEscaped = char === "\\" && !isEscaped;
  }

  return at === json.length;
}

/**
 * Where the structure a text holds stands. In a message it is read as text parts, as a model's own
 * answer, or by its names; not beside a tool's mark or a role, which can be a result sent back.
 */
function placeOfParsed({ parsed, walk }: { parsed: string | object; walk: Walk }): Place {
  if (!SAID_PLACES.has(walk.place) || typeof parsed === "string") return walk.place;
  if (!walk.speaker || !walk.isFreeOfMarks() || !isFreeOfRoles(parsed)) return "data";
  const isTextPartList =
    Array.isArray(parsed) && parsed.every((item) => isRecord(item) && isTextPart(item));
  if (isTextPartList) return "content";
  const { role } = walk.speaker;

  return walk.isModelStep && (role === "assistant" || role === "model") ? "answer" : "box";
}

function isTextPart({ type }: JsonRecord): boolean {
  return TEXT_TYPES.has(type);
}

/** What is safe in a string's parsed JSON or repr; the string as is if that is all it holds. */
function showKnownInParsed({
  value,
  parsed,
  walk,
}: {
  value: string;
  parsed: string | object;
  walk: Walk;
}): string {
  const place = placeOfParsed({ parsed, walk });
  const shown = showKnown(parsed, { ...walk, depth: walk.depth + 1, place });
  if (shown === walk.placeholder) return walk.placeholder;
  const json = JSON.stringify(shown);

  return isSameButSpacing({ value, json }) ? value : json;
}

/** A string's plain text where text is expected, and what its JSON or repr holds that is safe. */
function showKnownInString(value: string, walk: Walk): string {
  const { placeholder, place } = walk;
  // Every hidden field is walked again, and a placeholder opening with `[` is costly to parse.
  if (value === placeholder) return value;
  const parsed = parseSerialisedString(value);
  if (parsed !== undefined) return showKnownInParsed({ value, parsed, walk });
  if (!TEXT_PLACES.has(place) || (place === "speech" && !walk.isFreeOfMarks())) return placeholder;
  const isCutShort = mayBeSerialised(value) && !value.trimStart().startsWith('"');

  return isCutShort ? placeholder : showPlainText({ value, walk });
}

/** Who spoke a record, by its role or by the type LangChain gives a message; else undefined. */
function roleOf(record: JsonRecord): unknown {
  if (record.role == null) {
    return "content" in record ? ROLE_BY_LANGCHAIN_TYPE.get(record.type) : undefined;
  }

  return SPOKEN_ROLES.has(record.role) && hasMessageType(record) ? record.role : undefined;
}

/**
 * Whether a message's role is the customer's and not our intake's. Intake wraps a whole value that
 * had none as `[{ role, content }]` and keeps no trace of it, so a message that could be such a
 * wrapper counts as one. It never writes LangChain's `type`, a further field or a second role.
 */
function isRoleSent({ record, walk }: { record: JsonRecord; walk: Walk }): boolean {
  if (record.role == null || walk.isBelowIntake) return true;

  return Object.keys(record).some((key) => !INTAKE_MESSAGE_KEYS.has(key));
}

function holdsSeveralRoles(items: readonly unknown[]): boolean {
  const roles = items.map((item) => (isRecord(item) ? item.role : undefined));

  return new Set(roles.filter((role) => SPOKEN_ROLES.has(role))).size > 1;
}

/** A LangChain constructor's class, or undefined for any other record. */
function langChainClassOf({ type, id }: JsonRecord): unknown {
  return type === "constructor" && Array.isArray(id) ? (id as unknown[]).at(-1) : undefined;
}

/** A LangChain message whose arguments leave out who speaks, with the type its class gives it. */
function nameLangChainSpeaker(record: JsonRecord): JsonRecord {
  const type = LANGCHAIN_TYPE_BY_CLASS.get(langChainClassOf(record));

  return type && isRecord(record.kwargs)
    ? { ...record, kwargs: { type, ...record.kwargs } }
    : record;
}

/** Where a constructor's arguments stand: its class decides whether their `content` was spoken. */
function placeOfArguments(record: JsonRecord): Place {
  if (isOfToolKind(record)) return "data";
  const isMessage = isRecord(record.kwargs) && "content" in record.kwargs;

  return isMessage && !LANGCHAIN_TYPE_BY_CLASS.has(langChainClassOf(record)) ? "data" : "box";
}

/** Where a field stands by its name alone, in a record no format's own path leads through. */
function placeOfName({ key, walk }: { key: string; walk: Walk }): Place {
  if (walk.place === "candidate") return "data";
  if (BOX_KEYS.has(key)) return "box";
  if (walk.place === "messages") return "data";
  if (SPEECH_KEYS.has(key)) return "speech";
  if (!SPEECH_KEYS_IF_SPOKEN.has(key)) return "data";

  return isSpoken(walk) ? "speech" : "box";
}

/** Where a field of a message's part stands: its text, or `data`. */
function placeInPart({ key, record }: { key: string; record: JsonRecord }): Place {
  const isText = isTextPart(record);
  const isWords = key === "text" ? isText || record.type == null : key === "content" && isText;

  return isWords ? "words" : "data";
}

function placeInNumbered(key: string): Place {
  if (key === "message_content") return "part";

  return /^\d+$/.test(key) ? "numbered" : "data";
}

/** Where one field of a record that is no message stands: on a known path or name, or `data`. */
function placeOfField({
  key,
  record,
  walk,
}: {
  key: string;
  record: JsonRecord;
  walk: Walk;
}): Place {
  const { place } = walk;
  if (place === "answer") return OFFER_KEYS.has(key) ? "data" : "answer";
  if (place === "numbered") return placeInNumbered(key);
  if (place === "content" || place === "part") return placeInPart({ key, record });
  if (isTypedValue({ key, place })) return TYPED_VALUE_PLACES.get(record.type) ?? "data";
  if (record.type === "constructor") return key === "kwargs" ? placeOfArguments(record) : "data";
  if (!hasMessageType(record) && !BOX_TYPES.has(record.type)) return "data";
  const path = `${place === "value" ? "body" : place}.${key}`;

  return MESSAGE_PATHS.get(path) ?? placeOfName({ key, walk });
}

/** Whether a field is the value of LangWatch's `{ type, value }`, alone or in a list of them. */
function isTypedValue({ key, place }: { key: string; place: Place }): boolean {
  return key === "value" && (place === "value" || place === "item");
}

/** Places whose items stand where the list does. */
const SAME_FOR_ITEMS: ReadonlySet<Place> = new Set(["part", "numbered", "answer"]);

/** Where an item of a list stands: at the root, a message or one wrapped as a choice. */
function placeOfItem({ item, place }: { item: unknown; place: Place }): Place {
  if (SAME_FOR_ITEMS.has(place)) return place;
  if (place === "content") return "part";
  const isRoot = place === "value" || place === "body";
  const isInBox = place === "box" || place === "speech" || (isRoot && Array.isArray(item));
  if (isInBox) return typeof item === "string" ? "data" : "box";
  if (!isRecord(item)) return "data";
  if (place === "list") return "value";

  return isRoot ? "item" : place;
}

/** What stands in for a record with nothing safe in it, in the shape its place asks for. */
function hiddenRecord(record: JsonRecord, { placeholder, place }: Walk): unknown {
  if (place === "content" || place === "part") return { type: "text", text: placeholder };
  if (place === "value" && "value" in record) return { type: "text", value: placeholder };

  return placeholder;
}

/** Whether a field only says what shape its record has: whose turn it is, or a known type. */
function isShapeField({
  key,
  value,
  isMessage,
}: {
  key: string;
  value: unknown;
  isMessage: boolean;
}): boolean {
  if (key === "role") return isMessage;
  if (key !== "type") return false;

  return isMessage || SHAPE_TYPES.has(value) || BOX_TYPES.has(value) || value === "constructor";
}

/**
 * Whether a message's content is a step's own record, which intake puts there as it came. It is
 * read by its names; a record with a role, a text or a type of its own is a part, or a result.
 */
function isBoxedContent({ record, walk }: { record: JsonRecord; walk: Walk }): boolean {
  if (walk.place !== "content" || !walk.speaker) return false;
  if (record.role != null || "text" in record) return false;
  const isBoxType = record.type === "constructor" || BOX_TYPES.has(record.type);

  return (record.type == null || isBoxType) && walk.isFreeOfMarks();
}

/** A record as it may be read: a tool turn by its identity, any other by its known safe fields. */
function showKnownInRecord(source: JsonRecord, outer: Walk): unknown {
  const record = nameLangChainSpeaker(source);
  const isBox = outer.place === "speech" || isBoxedContent({ record, walk: outer });
  const walk: Walk = isBox ? { ...outer, place: "box" } : outer;
  const { placeholder, depth, place } = walk;
  const role = MESSAGE_PLACES.has(place) ? roleOf(record) : undefined;
  const isMessage = role !== undefined;
  const hasToolPointer = pointsToTool(record);
  const isInMessage = isMessage || place === "content" || place === "part";
  if (isToolResult(record) || isToolCall(record) || (hasToolPointer && isInMessage)) {
    return keepIdentityOnly({ value: record, placeholder, depth, isUnderCallKey: false });
  }
  // In a shape not known here, all that stands beside a call's id or a tool's name can be data.
  if (hasToolPointer || (!isMessage && isRunRecord(record))) return hiddenRecord(record, walk);
  const speaker = isMessage ? { role, isSent: isRoleSent({ record, walk }) } : walk.speaker;

  return showFields({ record, isMessage, walk: { ...walk, speaker } });
}

/** A record with its known safe fields left; one with none is hidden whole, as keys can be data. */
function showFields({
  record,
  isMessage,
  walk,
}: {
  record: JsonRecord;
  isMessage: boolean;
  walk: Walk;
}): unknown {
  const shown: JsonRecord = {};
  let holdsKnown = isMessage;
  for (const [key, item] of Object.entries(record)) {
    if (isShapeField({ key, value: item, isMessage })) {
      shown[key] = item;
      continue;
    }
    shown[key] = showField({ key, item, record, isMessage, walk });
    holdsKnown ||= shown[key] != null && shown[key] !== walk.placeholder;
  }

  return holdsKnown ? shown : hiddenRecord(record, walk);
}

/** One field of a record as it may be read: a list of calls by identity, else by its place. */
function showField({
  key,
  item,
  record,
  isMessage,
  walk,
}: {
  key: string;
  item: unknown;
  record: JsonRecord;
  isMessage: boolean;
  walk: Walk;
}): unknown {
  const depth = walk.depth + 1;
  if (TOOL_CALL_KEYS.has(key)) {
    return keepIdentityOnly({
      value: item,
      placeholder: walk.placeholder,
      depth,
      isUnderCallKey: true,
    });
  }
  const place = isMessage
    ? (MESSAGE_FIELDS.get(key) ?? "data")
    : placeOfField({ key, record, walk });
  // LangWatch's own `{ type, value }` is no layer of the customer's: its value is still the whole.
  const isWrapper = !isMessage && isTypedValue({ key, place: walk.place });

  return showKnown(item, {
    ...walk,
    depth,
    place,
    isBelowIntake: walk.isBelowIntake || !isWrapper,
  });
}

function showKnownInArray(items: readonly unknown[], walk: Walk): unknown {
  const { placeholder, place } = walk;
  const depth = walk.depth + 1;
  const isBelowIntake = walk.isBelowIntake || holdsSeveralRoles(items);
  const shown = items.map((item) =>
    showKnown(item, { ...walk, depth, isBelowIntake, place: placeOfItem({ item, place }) }),
  );
  if (shown.every((item) => item === placeholder)) return placeholder;
  if (!CONVERSATION_PLACES.has(place)) return shown;

  return shown.map((item) =>
    item === placeholder ? { role: "unknown", content: placeholder } : item,
  );
}

function showKnown(captured: unknown, walk: Walk): unknown {
  const value = openOtlp(captured);
  if (value == null || isEmpty(value)) return value;
  if (walk.place === "data" || walk.depth > MAX_DEPTH) return walk.placeholder;
  if (typeof value === "string") return showKnownInString(value, walk);
  if (walk.place === "words") return walk.placeholder;
  if (Array.isArray(value)) return showKnownInArray(value, walk);

  return isRecord(value) ? showKnownInRecord(value, walk) : walk.placeholder;
}

/**
 * A captured value with only what is known safe left: text whose speaker is known, text in a field
 * named as speech where nothing in `value` marks a tool's data, and a known tool turn's name and
 * id. All else reads `placeholder`, at any depth and in strings. `isModelStep`: a model wrote it.
 */
export function hideToolTurns({
  value,
  placeholder,
  place = "data",
  isModelStep = false,
}: {
  value: unknown;
  placeholder: string;
  place?: TextPlace;
  isModelStep?: boolean;
}): unknown {
  let isFree: boolean | undefined;
  let steps: ConversationSteps | undefined;
  const isFreeOfMarks = (): boolean => (isFree ??= isFreeOfToolMarks(value));
  const conversation = (): ConversationSteps => (steps ??= readConversationSteps(value));

  return showKnown(value, {
    placeholder,
    depth: 0,
    place,
    isModelStep,
    isFreeOfMarks,
    conversation,
    isBelowIntake: false,
  });
}

/** Which attributes a read may show: known ones, and text where `placeOf` says what a key holds. */
interface AttributeDoor {
  placeholder: string;
  isVisible: (attribute: { path: string; value: unknown }) => boolean;
  /** Left out where no text can be placed (a tool's span, an event, a trace): keys alone decide. */
  placeOf?: (path: string) => TextPlace;
  /** Whether the attributes are those of a model's step. */
  isModelStep?: boolean;
}

/** Attributes, flat or nested under dotted keys, with every value the door does not show hidden. */
export function hideAttributeToolTurns<T extends JsonRecord | null | undefined>({
  attributes,
  ...door
}: AttributeDoor & { attributes: T }): T {
  if (!attributes) return attributes;

  return showKnownAttributes({ node: attributes, prefix: "", depth: 0, door }) as T;
}

function showKnownAttributes({
  node,
  prefix,
  depth,
  door,
}: {
  node: JsonRecord;
  prefix: string;
  depth: number;
  door: AttributeDoor;
}): JsonRecord {
  return Object.fromEntries(
    Object.entries(node).map(([key, item]) => {
      const path = `${prefix}${key}`;
      const place = door.placeOf?.(path);
      if (isRecord(item) && depth <= MAX_DEPTH && holdsAttributes({ path, item, place })) {
        const nested = { node: item, prefix: `${path}.`, depth: depth + 1, door };
        return [key, showKnownAttributes(nested)];
      }
      const isVisible = !isRecord(item) && door.isVisible({ path, value: item });
      if (item == null || isVisible) return [key, item];

      return [
        key,
        place === undefined
          ? door.placeholder
          : hideToolTurns({
              value: item,
              placeholder: door.placeholder,
              place,
              isModelStep: door.isModelStep,
            }),
      ];
    }),
  );
}

/** Whether a record is attributes nested under `path`, not one value: `input` can be either. */
function holdsAttributes({
  path,
  item,
  place = "data",
}: {
  path: string;
  item: JsonRecord;
  place: TextPlace | undefined;
}): boolean {
  return isAttributeNamespace(path) && (place === "data" || !("type" in item || "role" in item));
}
