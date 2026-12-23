/**
 * National ID numbers an evaluator check finds on their check digits, beside the model's findings:
 * the same native recognizers Strict redaction runs as its floor.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { PiiModelFinding } from "@langwatch/data-privacy-contract";
import { NATIONAL_ID_PII_ENTITIES } from "@langwatch/redaction";
import {
  aadhaarValid,
  allReadings,
  applyEdits,
  cpfValid,
  findEssentialPii,
  mergeRanges,
  NATIONAL_ID_VALIDATORS,
  sourceRange,
  withoutListNumbers,
} from "@langwatch/redaction/pii";

import { codeUnitToCodepointConverter } from "./pii-analysis.rules.ts";
import { rebuiltModelMask } from "./pii-redaction-split.rules.ts";

/** The national IDs the native engine proves by check digit, which the model may not know. */
export const NATIONAL_ID_ENTITIES: readonly string[] = [
  "IN_AADHAAR",
  "BR_CPF",
  ...NATIONAL_ID_PII_ENTITIES,
];

/** Each national ID's check-digit test: a finding is reported only on proof, never on context. */
const CHECK_DIGIT_VALID: Readonly<Record<string, (raw: string) => boolean>> = {
  IN_AADHAAR: aadhaarValid,
  BR_CPF: cpfValid,
  ...Object.fromEntries(
    NATIONAL_ID_PII_ENTITIES.map((entity) => [entity, NATIONAL_ID_VALIDATORS.get(entity)!]),
  ),
};

/** How much text one native scan reads, below the engine's own limit, and how far scans overlap. */
const SCAN_WINDOW = 200_000;
const SCAN_OVERLAP = 200;
/** How close to a cut window edge a match may not reach: its neighbour group may be cut off. */
const CUT_EDGE_MARGIN = 2;

/** A run of digit groups, each split from the next by one separator, as a number is written. */
const DIGIT_RUN = /\d+(?:[ .-]\d+)*/g;

/** Most digit groups one national ID is written in when its groups are split by spaces. */
const MAX_SPACED_GROUPS = 3;

/** The national IDs a check asked for, its entity names given in any case. */
function requestedNationalIds(entities: readonly string[]): string[] {
  const requested = new Set(entities.map((name) => name.toUpperCase()));
  return NATIONAL_ID_ENTITIES.filter((entity) => requested.has(entity));
}

type FoundInView = Readonly<{ start: number; end: number; entity: string; raw: string }>;
/** `isEscaped` when the text writes the number with JSON escapes in it, so not as `raw`. */
type FoundId = FoundInView & Readonly<{ isEscaped: boolean }>;

const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= "0" && char <= "9";

/**
 * Whether the number at [start, end) continues into a neighbouring digit, or into a neighbouring
 * group joined by one of its own separators (a bare number by "." or "-"), so it is part of more.
 */
function embeddedInLongerNumber({
  text,
  start,
  end,
}: {
  text: string;
  start: number;
  end: number;
}): boolean {
  const own = new Set(text.slice(start, end).match(/[ .-]/g) ?? []);
  const joins = own.size > 0 ? own : new Set([".", "-"]);
  const before = text[start - 1];
  const after = text[end];
  if (isDigit(before) || isDigit(after)) return true;
  const joinedBefore = before !== undefined && joins.has(before) && isDigit(text[start - 2]);
  const joinedAfter = after !== undefined && joins.has(after) && isDigit(text[end + 1]);
  return joinedBefore || joinedAfter;
}

/** Whether a match reaches an edge where the window cut the text, so it may be part of more. */
function touchesCutEdge({
  start,
  end,
  from,
  windowLength,
  textLength,
}: {
  start: number;
  end: number;
  from: number;
  windowLength: number;
  textLength: number;
}): boolean {
  const cutBefore = from > 0 && start < CUT_EDGE_MARGIN;
  const cutAfter = from + windowLength < textLength && end > windowLength - CUT_EDGE_MARGIN;
  return cutBefore || cutAfter;
}

/** Every check-digit-valid national ID in `text`, in UTF-16 offsets, however its JSON is read. */
function findNationalIds({ text, wanted }: { text: string; wanted: readonly string[] }): FoundId[] {
  const ids: FoundId[] = [];
  for (const reading of allReadings(text)) {
    for (const found of findInView({ text: reading.view, wanted })) {
      const { start, end } = sourceRange(reading, found);
      const isEscaped = text.slice(start, end) !== found.raw;
      ids.push({ ...found, start, end, isEscaped });
    }
  }
  return mergeRanges(ids);
}

/**
 * The national IDs of one reading, scanned in overlapping windows so a text past the native
 * engine's scan limit is read to its end. A match at a cut edge is left to the neighbouring
 * window, which sees the whole number.
 */
function findInView({ text, wanted }: { text: string; wanted: readonly string[] }): FoundInView[] {
  const byStart = new Map<number, FoundInView>();
  const items = withoutListNumbers(text);
  for (let from = 0; from < text.length; from += SCAN_WINDOW - SCAN_OVERLAP) {
    const window = text.slice(from, from + SCAN_WINDOW);
    for (const found of findEssentialPii({ text: window, entities: wanted })) {
      const raw = window.slice(found.start, found.end);
      if (!CHECK_DIGIT_VALID[found.entity]?.(raw)) continue;
      const edge = { from, windowLength: window.length, textLength: text.length };
      if (touchesCutEdge({ start: found.start, end: found.end, ...edge })) continue;
      const start = from + found.start;
      if (embeddedInLongerNumber({ text: items, start, end: start + raw.length })) continue;
      byStart.set(start, { start, end: start + raw.length, entity: found.entity, raw });
    }
    if (from + SCAN_WINDOW >= text.length) break;
  }
  return [...byStart.values()];
}

type Located = Readonly<{ found: FoundId; start: number; end: number }>;

/**
 * The located numbers no single model finding fully covers, in one sweep: both lists sorted by
 * start, the model's findings let in as the numbers' starts grow, tracking the furthest end.
 */
function notCovered({
  located,
  findings,
}: {
  located: readonly Located[];
  findings: readonly PiiModelFinding[];
}): Located[] {
  const byStart = findings.toSorted((a, b) => a.start - b.start);
  let next = 0;
  let furthestEnd = -1;
  const kept: Located[] = [];
  for (const item of located.toSorted((a, b) => a.start - b.start)) {
    while (next < byStart.length && byStart[next]!.start <= item.start) {
      furthestEnd = Math.max(furthestEnd, byStart[next]!.end);
      next++;
    }
    if (furthestEnd < item.end) kept.push(item);
  }
  return kept;
}

/**
 * The model's answer with every requested, check-digit-valid national ID it missed added as a
 * finding of score 1, and masked in the anonymized text as the model masks its own.
 */
export function withNationalIdFindings({
  text,
  entities,
  findings,
  anonymized,
}: {
  text: string;
  entities: readonly string[];
  findings: readonly PiiModelFinding[];
  anonymized: string | undefined;
}): { findings: PiiModelFinding[]; anonymized: string | undefined } {
  const wanted = requestedNationalIds(entities);
  if (wanted.length === 0) return { findings: [...findings], anonymized };
  const toCodePoint = codeUnitToCodepointConverter(text);
  const located = findNationalIds({ text, wanted }).map((found) => ({
    found,
    start: toCodePoint(found.start),
    end: toCodePoint(found.end),
  }));
  const missed = notCovered({ located, findings });
  if (missed.length === 0) return { findings: [...findings], anonymized };
  const added = missed.map(({ found, start, end }) => ({
    entity_type: found.entity,
    score: 1,
    start,
    end,
  }));
  const merged = [...findings, ...added].toSorted((a, b) => a.start - b.start);
  if (anonymized === undefined) return { findings: merged, anonymized };
  const answer = maskedAnswer({ text, anonymized, findings, merged, missed });
  return { findings: merged, anonymized: answer.kind === "masked" ? answer.text : undefined };
}

/** The anonymized text to return, or none when no copy hides every added number. */
type MaskedAnswer = { kind: "masked"; text: string } | { kind: "withheld" };

/**
 * The anonymized text with the added numbers masked: rebuilt at the merged offsets when it is the
 * findings' mask, else each written run of added numbers is masked, rebuilding if one still shows.
 * Withheld when it cannot be rebuilt, or when an added number is written with escapes.
 */
function maskedAnswer({
  text,
  anonymized,
  findings,
  merged,
  missed,
}: {
  text: string;
  anonymized: string;
  findings: readonly PiiModelFinding[];
  merged: readonly PiiModelFinding[];
  missed: readonly Located[];
}): MaskedAnswer {
  const all = rebuiltModelMask({ text, findings: merged });
  const model = rebuiltModelMask({ text, findings });
  if (model.kind === "rebuilt" && model.masked === anonymized && all.kind === "rebuilt") {
    return { kind: "masked", text: all.masked };
  }
  // Rebuilt from the findings, the text would show again whatever else the model hid in it.
  if (missed.some(({ found }) => found.isEscaped)) return { kind: "withheld" };
  const entityOf = new Map(missed.map(({ found }) => [found.raw, found.entity]));
  const masked = withWrittenIdsMasked({ text: anonymized, entityOf }).replace(DIGIT_RUN, (run) =>
    maskedRun({ run, entityOf }),
  );
  const stillShown = missed.some(({ found }) => stillShows({ text: masked, raw: found.raw }));
  if (!stillShown) return { kind: "masked", text: masked };
  return all.kind === "rebuilt" ? { kind: "masked", text: all.masked } : { kind: "withheld" };
}

/** Text with each found number that carries a letter or a slash masked where it stands alone. */
function withWrittenIdsMasked({
  text,
  entityOf,
}: {
  text: string;
  entityOf: ReadonlyMap<string, string>;
}): string {
  let out = text;
  for (const [raw, entity] of entityOf) {
    if (!/[A-Za-z/()+]/.test(raw)) continue;
    out = out.replaceAll(
      new RegExp(
        `(?<![0-9A-Za-z])${raw.replaceAll(/[.*+?^${}()|[\]\\/-]/g, "\\$&")}(?![0-9A-Za-z])`,
        "gi",
      ),
      `<${entity}>`,
    );
  }
  return out;
}

/**
 * A digit run with each found number in it masked, when the run splits on single spaces into
 * found numbers only; otherwise the run is unchanged, so no digits inside a longer number go.
 */
function maskedRun({
  run,
  entityOf,
}: {
  run: string;
  entityOf: ReadonlyMap<string, string>;
}): string {
  const whole = entityOf.get(run);
  if (whole !== undefined) return `<${whole}>`;
  const parts = run.split(" ");
  const out: string[] = [];
  let at = 0;
  while (at < parts.length) {
    const size = [MAX_SPACED_GROUPS, 2, 1].find(
      (take) => at + take <= parts.length && entityOf.has(parts.slice(at, at + take).join(" ")),
    );
    if (size === undefined) return run;
    out.push(`<${entityOf.get(parts.slice(at, at + size).join(" "))}>`);
    at += size;
  }
  return out.join(" ");
}

/** Fewest digits of a found number a written number must hold to count as part of it. */
const SHOWN_DIGITS = 4;

/**
 * Whether `text` still writes the number `raw`, or a part of it of four digits or more, in any
 * grouping; a longer number that merely holds its digits does not count.
 */
function showsDigits({ text, raw }: { text: string; raw: string }): boolean {
  const digits = raw.replaceAll(/\D/g, "");
  if (digits.length < SHOWN_DIGITS) return false;
  return [...text.matchAll(DIGIT_RUN)].some(([run]) => {
    const shown = run.replaceAll(/\D/g, "");
    return shown.length >= SHOWN_DIGITS && digits.includes(shown);
  });
}

/** Letters and digits only, upper-cased: a number as written in any case and grouping. */
const compactUpper = (value: string): string => value.replaceAll(/[^0-9A-Za-z]/g, "").toUpperCase();

/**
 * Whether `text` still shows the number `raw`: its digits as `showsDigits` reads them, or, for a
 * number with letters, its letters and digits in any case and grouping.
 */
function stillShows({ text, raw }: { text: string; raw: string }): boolean {
  if (showsDigits({ text, raw })) return true;
  return /[A-Za-z]/.test(raw) && compactUpper(text).includes(compactUpper(raw));
}

/**
 * The text with every check-digit-valid national ID masked as `[ENTITY]`, read in windows to its
 * end: the pass telemetry gets when its project's policy could not be read, which needs no policy.
 */
export function maskNationalIdsInText(text: string): string {
  const found = findNationalIds({ text, wanted: NATIONAL_ID_ENTITIES });
  const edits = found.map(({ start, end, entity }) => ({ start, end, marker: `[${entity}]` }));
  return applyEdits({ text, edits });
}
