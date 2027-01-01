/**
 * Fits a run's spans to what LangWatch Judge (preview) reads at once: the longest attribute values
 * give up their middle first, so one huge tool answer never costs the judge the other spans. A
 * trace that fits is left as it is, and every cut says in place that text is missing.
 * @see modules/scenario/specs/judge-preview.feature
 */

import type * as ScenarioRunner from "@langwatch/scenario";
import { judgePreviewValueCutMarkOf } from "@langwatch/scenario-contract";

type JudgedSpan = ReturnType<ScenarioRunner.JudgeSpanCollector["getSpansForThread"]>[number];
type Attributes = JudgedSpan["attributes"];
type AttributeValue = Attributes[string];

/** Under the judge's own budget (128,000 tokens, 256 KB at its densest), with the chat beside it. */
export const JUDGE_TRACE_MAX_CHARACTERS = 200_000;
/** What a value keeps however many there are; past it the judge shortens the whole text itself. */
const MIN_VALUE_CHARACTERS = 400;

const MEDIA_DATA_URL = /data:([a-z]+\/[a-z0-9+.-]+);base64,([A-Za-z0-9+/=]+)/gi;

export function fitSpansForJudge({
  spans,
  maxCharacters = JUDGE_TRACE_MAX_CHARACTERS,
}: {
  spans: JudgedSpan[];
  maxCharacters?: number;
}): JudgedSpan[] {
  if (limitOf({ texts: textsOf(spans), maxCharacters }) === undefined) return spans;
  const light = mapTexts({ spans, change: withoutMediaData });
  const limit = limitOf({ texts: textsOf(light), maxCharacters });
  if (limit === undefined) return light;
  return mapTexts({ spans: light, change: (text) => withoutMiddle({ text, limit }) });
}

/** The length every longer text is cut to so that all of them fit; undefined when they do. */
function limitOf({
  texts,
  maxCharacters,
}: {
  texts: ReadonlySet<string>;
  maxCharacters: number;
}): number | undefined {
  const lengths = [...texts].map((text) => text.length).sort((a, b) => a - b);
  let left = maxCharacters;
  for (const [at, length] of lengths.entries()) {
    const share = Math.floor(left / (lengths.length - at));
    if (length > share) return Math.max(share, MIN_VALUE_CHARACTERS);
    left -= length;
  }
  return undefined;
}

/** Each text once: the digest prints a repeated one as a reference to the first. */
function textsOf(spans: readonly JudgedSpan[]): ReadonlySet<string> {
  const texts = new Set<string>();
  mapTexts({
    spans,
    change: (text) => {
      texts.add(text);
      return text;
    },
  });
  return texts;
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
  return text.replace(
    MEDIA_DATA_URL,
    (_, mediaType: string, data: string) => `[${mediaType}, ~${data.length} bytes]`,
  );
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
