/**
 * The model's findings placed on the text as it was sent. The model answers the Presidio route,
 * whose offsets count code points of the content it analysed: the text Python-stripped, and when
 * that content is JSON, its `\n`, `\t` and `\r` escapes unfolded into one character each (saas
 * `apps/pii-redaction-model`, `presidioContentOf`). Both readings are tried, and one is kept only
 * when it rebuilds the model's own masked text exactly, so a finding is never placed by a guess.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import {
  mergeOverlapping,
  type PresidioFinding,
  presidioFindingsSchema,
} from "./pii-analysis.rules.ts";
import { isPythonSpace } from "./python-whitespace.rules.ts";

/** A finding on the sent text: UTF-16 offsets, the model's entity and its score. */
export type PlacedFinding = Readonly<{ start: number; end: number; entity: string; score: number }>;

/** One analysed character and the UTF-16 range of the sent text it stands for. */
type AnalysedText = Readonly<{
  chars: readonly string[];
  starts: readonly number[];
  ends: readonly number[];
}>;

const UNFOLDED: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r" };
const FOLDED: Readonly<Record<string, string>> = { "\n": "\\n", "\t": "\\t", "\r": "\\r" };

/** The content the model analysed, read with or without unfolding escapes. */
export function analysedTextOf({ text, unfold }: { text: string; unfold: boolean }): AnalysedText {
  const points: { char: string; at: number }[] = [];
  let at = 0;
  for (const char of text) {
    points.push({ char, at });
    at += char.length;
  }
  let first = 0;
  let last = points.length;
  while (first < last && isPythonSpace(points[first]?.char)) first++;
  while (last > first && isPythonSpace(points[last - 1]?.char)) last--;

  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = first; i < last; i++) {
    const point = points[i];
    if (!point) break;
    const next = points[i + 1];
    const unfolded =
      unfold && point.char === "\\" && i + 1 < last && next ? UNFOLDED[next.char] : void 0;
    if (unfolded !== void 0) {
      chars.push(unfolded);
      starts.push(point.at);
      ends.push(point.at + 2);
      i++;
      continue;
    }
    chars.push(point.char);
    starts.push(point.at);
    ends.push(point.at + point.char.length);
  }
  return { chars, starts, ends };
}

/** The model's masked text for these findings, as it builds it: `<ENTITY>` per merged finding. */
export function maskedTextOf({
  chars,
  findings,
  fold,
}: {
  chars: readonly string[];
  findings: readonly PresidioFinding[];
  fold: boolean;
}): string {
  let masked = "";
  let cursor = 0;
  for (const { entity_type, start, end } of mergeOverlapping(findings)) {
    masked += chars.slice(cursor, start).join("") + `<${entity_type}>`;
    cursor = end;
  }
  masked += chars.slice(cursor).join("");
  return fold ? masked.replace(/[\n\t\r]/g, (char) => FOLDED[char] ?? char) : masked;
}

/** Whether Python's json.loads would read the content, as the model decides it (NaN aside). */
function looksLikeJson(content: string): boolean {
  if (/NaN|Infinity/.test(content)) return true;
  try {
    JSON.parse(content);
    return true;
  } catch {
    return false;
  }
}

/**
 * The findings on the sent text, or `unplaceable` when neither reading rebuilds the model's masked
 * text, an empty list of findings included: the caller then refuses the request rather than
 * answer with a value left in.
 */
export function placeFindings({
  text,
  findings,
  masked,
}: {
  text: string;
  findings: unknown;
  masked: unknown;
}): PlacedFinding[] | "unplaceable" {
  const parsed = presidioFindingsSchema.safeParse(findings);
  if (!parsed.success) return "unplaceable";
  // Checked even with no findings: an answer is trusted only when its masked text is this text.
  if (typeof masked !== "string") return "unplaceable";

  const plain = analysedTextOf({ text, unfold: false });
  const readings = looksLikeJson(plain.chars.join("")) ? [true, false] : [false, true];
  for (const unfold of readings) {
    const analysed = unfold ? analysedTextOf({ text, unfold: true }) : plain;
    const inBounds = parsed.data.every(
      (finding) =>
        finding.start >= 0 && finding.start < finding.end && finding.end <= analysed.chars.length,
    );
    if (!inBounds) continue;
    if (maskedTextOf({ chars: analysed.chars, findings: parsed.data, fold: unfold }) !== masked) {
      continue;
    }
    return parsed.data.map((finding) => ({
      start: analysed.starts[finding.start] ?? 0,
      end: analysed.ends[finding.end - 1] ?? 0,
      entity: finding.entity_type,
      score: finding.score,
    }));
  }
  return "unplaceable";
}
