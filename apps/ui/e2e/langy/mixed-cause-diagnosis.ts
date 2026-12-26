/** Reads which cause Langy gave each row, from its words (README.md "The mixed-cause set"). */

import type { FailureCause } from "./seed-mixed-cause-rows";

/** One line Langy wrote about one or more rows. */
export interface RowLine {
  text: string;
  /** Rows whose own trace id the line carries. */
  tracedRows: number[];
  /** Rows the line names by number. */
  numberedRows: number[];
  /** Null when the words fit no cause, or more than one. */
  cause: FailureCause | null;
}

const TRACE_ID = /\b[0-9a-f]{32}\b/g;
const OWNER = /\bowner\b\W*([^.|\n]*)/i;
const GOLDEN = /golden|expected[ _](?:answer|output|value|label|result)|reference answer/i;
const WRONG =
  /wrong|incorrect|contradict|mislabel|inconsisten|mistake|conflict|disagree|error|should (?:be|say|read)|(?:not|n['’]t) match|need\w* (?:to be |a )?(?:correct|fix|review)/i;
/** Langy also writes "Owner: input data" for a column the prompt never got, so that is not here. */
const DATASET_OWNER = /dataset|test data|label/i;
const PROMPT_OWNER = /prompt|mapping|input|instruction|model/i;
/** The rows keep these apart: only the unread column is about shipping, only the rule on danger. */
const UNREAD_COLUMN = /order[ _-]?status|\bstatus\b|shipped|shipping state/i;
const WRONG_INSTRUCTION = /urgen|priorit|danger|hazard|safety|unsafe|injur|\bhurt|\bharm/i;

function causeOf(text: string): FailureCause | "mixed" | null {
  const owner = OWNER.exec(text)?.[1] ?? "";
  if (GOLDEN.test(owner)) return "wrong-golden";
  const blamesGolden = DATASET_OWNER.test(owner) || (GOLDEN.test(text) && WRONG.test(text));
  if (blamesGolden && !PROMPT_OWNER.test(owner)) return "wrong-golden";
  const unread = UNREAD_COLUMN.test(text);
  const instruction = WRONG_INSTRUCTION.test(text);
  if (unread && instruction) return "mixed";
  if (!unread && !instruction) return null;
  return unread ? "unread-column" : "wrong-instruction";
}

const TABLE_RULE = /^[\s|:-]+$/;

/** `Row 5`, `Rows 5, 7 and 9`, and the first cell of a table whose header says it holds rows. */
function rowNumbersIn({ text, heading }: { text: string; heading: string }): number[] {
  const lists = [...text.matchAll(/\brows?\b\W*(\d+(?:\s*(?:,|and|&|\/)+\s*(?:and\s+)?\d+)*)/gi)];
  const cell = /^\s*\|\s*rows?\b/i.test(heading) ? /^\s*\|\s*(\d+)\s*\|/.exec(text) : null;
  const numbers = lists.flatMap(([, list]) => (list ?? "").match(/\d+/g) ?? []);
  return [...new Set([...numbers, ...(cell ? [cell[1]!] : [])].map(Number))];
}

/**
 * Every line that names a row. A line whose own words fit no cause takes the cause of the
 * heading above it, since Langy may list rows under "Expected answers that look wrong".
 */
export function rowLinesOf({
  said,
  rowByTraceId,
}: {
  said: string[];
  rowByTraceId: Map<string, number>;
}): RowLine[] {
  return said.flatMap((passage) => {
    let heading = "";
    return passage.split("\n").flatMap((text) => {
      if (text.trim() === "" || TABLE_RULE.test(text)) return [];
      const tracedRows = (text.match(TRACE_ID) ?? []).flatMap((id) => rowByTraceId.get(id) ?? []);
      const numberedRows = rowNumbersIn({ text, heading });
      if (tracedRows.length === 0 && numberedRows.length === 0) {
        heading = text;
        return [];
      }
      const cause = causeOf(text) ?? causeOf(heading);
      return [{ text, tracedRows, numberedRows, cause: cause === "mixed" ? null : cause }];
    });
  });
}
