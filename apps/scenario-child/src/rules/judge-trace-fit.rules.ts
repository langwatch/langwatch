/**
 * Fits a run's spans to what LangWatch Judge (preview) reads at once. It measures the digest, which
 * prints a repeated text once, so a trace that fits is left as it is. In a longer one the longest
 * texts give up their middle first, and every cut says in place that text is missing.
 * @see modules/scenario/specs/judge-preview.feature
 */

import * as ScenarioRunner from "@langwatch/scenario";
import { judgePreviewValueCutMarkOf } from "@langwatch/scenario-contract";

type JudgedSpan = ReturnType<ScenarioRunner.JudgeSpanCollector["getSpansForThread"]>[number];
type Attributes = JudgedSpan["attributes"];
type AttributeValue = Attributes[string];

/** Digest size in UTF-8, as the judge counts it: its 128,000 tokens at 2 bytes, less the chat. */
export const JUDGE_TRACE_MAX_BYTES = 200_000;
/** What a text keeps however many there are; past it the judge shortens the whole digest itself. */
const MIN_TEXT_CHARACTERS = 400;
/** The digest prints a shorter text again each time, a longer one only once. */
const PRINTED_ONCE_FROM_CHARACTERS = 50;
/** The search for the longest texts that fit stops when a next step would gain less than 5%. */
const CLOSE_ENOUGH = 1.05;

const MEDIA_DATA_URL = /data:([a-z]+\/[a-z0-9+.-]+);base64,([A-Za-z0-9+/=]+)/gi;
/** A part of a message that may hold bare base64, also in JSON kept as a text inside JSON. */
const MEDIA_PART = /"type\\*"\s*:\s*\\*"(?:file|image)\\*"/;
const BARE_BASE64 = /^[A-Za-z0-9+/=]{1000,}$/;

export function fitSpansForJudge({
  spans,
  maxBytes = JUDGE_TRACE_MAX_BYTES,
}: {
  spans: JudgedSpan[];
  maxBytes?: number;
}): JudgedSpan[] {
  const fits = (candidate: JudgedSpan[]) => digestBytesOf(candidate) <= maxBytes;
  if (fits(spans)) return spans;
  let hasMedia = false;
  const light = mapTexts({
    spans,
    change: (text) => {
      const words = withoutMediaData(text);
      hasMedia ||= words !== text;
      return words;
    },
  });
  if (hasMedia && fits(light)) return light;

  const known: KnownTexts = { json: new Map(), cutAsOneAt: new Map() };
  const cutTo = (limit: number) =>
    mapTexts({ spans: light, change: shortenerOf({ limit, known }) });
  let [fitting, tooLong] = [MIN_TEXT_CHARACTERS, Math.max(maxBytes, MIN_TEXT_CHARACTERS)];
  let best = cutTo(fitting);
  if (!fits(best)) return best;
  while (tooLong / fitting > CLOSE_ENOUGH) {
    const limit = Math.round(Math.sqrt(fitting * tooLong));
    const candidate = cutTo(limit);
    if (fits(candidate)) [fitting, best] = [limit, candidate];
    else tooLong = limit;
  }
  return best;
}

function digestBytesOf(spans: JudgedSpan[]): number {
  return Buffer.byteLength(ScenarioRunner.judgeSpanDigestFormatter.format(spans));
}

interface Shortened {
  text: string;
  /** Characters the digest prints for it the first time, and for every repeat after that. */
  first: number;
  repeat: number;
}

/** What one search learns about a text and every next limit can use again. */
interface KnownTexts {
  json: Map<string, unknown>;
  /** The highest limit so far at which a JSON text had to be cut as one text. */
  cutAsOneAt: Map<string, number>;
}

/**
 * Cuts texts to `limit`. JSON is opened as the digest opens it and its inner texts are cut, so it
 * stays JSON and repeats are still found. JSON made long by many small parts is cut as one text.
 */
function shortenerOf({
  limit,
  known,
}: {
  limit: number;
  known: KnownTexts;
}): (text: string) => string {
  const done = new Map<string, Shortened>();
  const shorten = (text: string): Shortened => {
    if (text.length < PRINTED_ONCE_FROM_CHARACTERS) {
      return { text, first: text.length, repeat: text.length };
    }
    const before = done.get(text);
    if (before) return { ...before, first: before.repeat };
    const shortened = shortenJson(text) ?? asOneText(text);
    done.set(text, shortened);
    return shortened;
  };
  const asOneText = (text: string): Shortened => {
    const cut = withoutMiddle({ text, limit });
    return { text: cut, first: cut.length, repeat: 0 };
  };
  const shortenJson = (text: string): Shortened | undefined => {
    if (limit <= (known.cutAsOneAt.get(text) ?? 0)) return undefined;
    if (!known.json.has(text)) known.json.set(text, jsonOf(text));
    const json = known.json.get(text);
    if (json === undefined) return undefined;
    const shortened = unlessTooDeep(() => withShorterParts({ text, json, shorten }));
    if (!shortened) return undefined;
    // Twice, so that one inner text cut to the limit does not cut the JSON around it as well.
    if (shortened.first <= 2 * limit) return shortened;
    known.cutAsOneAt.set(text, limit);
    return undefined;
  };
  return (text) => shorten(text).text;
}

/** A JSON text with its inner texts shortened, and what the digest prints of it. */
function withShorterParts({
  text,
  json,
  shorten,
}: {
  text: string;
  json: unknown;
  shorten: (part: string) => Shortened;
}): Shortened {
  let [notPrinted, notRepeated, isCut] = [0, 0, false];
  const shorter = mapJsonTexts({
    json,
    change: (part) => {
      if (part.length < PRINTED_ONCE_FROM_CHARACTERS) return part;
      const shortened = shorten(part);
      notPrinted += shortened.text.length - shortened.first;
      notRepeated += shortened.text.length - shortened.repeat;
      isCut ||= shortened.text !== part;
      return shortened.text;
    },
  });
  const whole = isCut ? JSON.stringify(shorter) : text;
  return { text: whole, first: whole.length - notPrinted, repeat: whole.length - notRepeated };
}

function jsonOf(text: string): unknown {
  const trimmed = text.trim();
  const isJson =
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (!isJson) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

/** JSON nested past what the call stack takes is no JSON to the digest either, but one text. */
function unlessTooDeep<Result>(read: () => Result): Result | undefined {
  try {
    return read();
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

function mapJsonTexts({
  json,
  change,
}: {
  json: unknown;
  change: (text: string) => string;
}): unknown {
  if (typeof json === "string") return change(json);
  if (Array.isArray(json)) return json.map((item) => mapJsonTexts({ json: item, change }));
  if (json === null || typeof json !== "object") return json;
  return Object.fromEntries(
    Object.entries(withoutMediaPartData({ ...json })).map(([key, item]) => [
      key,
      mapJsonTexts({ json: item, change }),
    ]),
  );
}

function mapTexts({
  spans,
  change,
}: {
  spans: readonly JudgedSpan[];
  change: (text: string) => string;
}): JudgedSpan[] {
  // A span's own fields and methods stay reachable through the prototype.
  return spans.map(
    (span) =>
      Object.create(span, {
        attributes: { value: attributesWith({ attributes: span.attributes, change }) },
        events: {
          value: span.events.map((event) => ({
            ...event,
            ...(event.attributes
              ? { attributes: attributesWith({ attributes: event.attributes, change }) }
              : {}),
          })),
        },
      }) as JudgedSpan,
  );
}

function attributesWith({
  attributes,
  change,
}: {
  attributes: Attributes;
  change: (text: string) => string;
}): Attributes {
  return Object.fromEntries(
    Object.entries(attributes).map(([key, value]) => [key, valueWith({ value, change })]),
  );
}

function valueWith({
  value,
  change,
}: {
  value: AttributeValue;
  change: (text: string) => string;
}): AttributeValue {
  if (typeof value === "string") return change(value);
  if (!Array.isArray(value)) return value;
  return value.map((item) => (typeof item === "string" ? change(item) : item)) as AttributeValue;
}

/** The judge reads no pictures or sound, so their data goes before any words do. */
function withoutMediaData(text: string): string {
  const words = text.replace(
    MEDIA_DATA_URL,
    (_, mediaType: string, data: string) => `[${mediaType}, ~${data.length} bytes]`,
  );
  const json = MEDIA_PART.test(words) ? jsonOf(words) : undefined;
  if (json === undefined) return words;
  const lighter = unlessTooDeep(() =>
    JSON.stringify(mapJsonTexts({ json, change: withoutMediaData })),
  );
  return lighter ?? words;
}

/** A file or picture part without its bare base64: its size stands in, which the digest prints. */
function withoutMediaPartData(part: Record<string, unknown>): Record<string, unknown> {
  const { type, mediaType, data, image } = part;
  if (type === "file" && typeof mediaType === "string" && typeof data === "string") {
    return { ...part, data: { bytes: data.length } };
  }
  if (type === "image" && typeof image === "string" && BARE_BASE64.test(image)) {
    return { ...part, image: { bytes: image.length } };
  }
  return part;
}

function withoutMiddle({ text, limit }: { text: string; limit: number }): string {
  if (text.length <= limit) return text;
  // The mark and its two line breaks count too, so what is shown stays within the limit.
  const markLength = judgePreviewValueCutMarkOf(text.length).length + 2;
  const kept = Math.floor((limit - markLength) / 2);
  // Half of a character pair at a cut is dropped with the middle.
  const head = text.slice(0, kept).replace(/[\uD800-\uDBFF]$/, "");
  const tail = text.slice(-kept).replace(/^[\uDC00-\uDFFF]/, "");
  const omitted = text.length - head.length - tail.length;
  return `${head}\n${judgePreviewValueCutMarkOf(omitted)}\n${tail}`;
}
