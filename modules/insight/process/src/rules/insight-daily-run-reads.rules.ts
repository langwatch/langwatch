/**
 * Whether a daily run read anything, from the tool calls of its settled turn. A run whose every
 * read failed knows nothing of the day, so its empty answer is no quiet day.
 * @see modules/insight/adrs/004-daily-run.md
 */

import { readCliErrorDocument } from "@langwatch/handled-error/langwatch-handled-error";
import {
  findLangwatchInvocations,
  parseCliJson,
  parseCliToolResult,
} from "@langwatch/langy-contract";
import { z } from "zod";

/** A tool call as Langy keeps it among a turn's parts; only a shell call holds a command. */
const shellCallSchema = z.object({
  type: z.string().startsWith("tool-"),
  state: z.string(),
  input: z.object({ command: z.string() }),
  output: z.string().optional(),
  errorText: z.string().optional(),
});

type ReadKind = "query" | "definition";
/** One read a run tried, and whether it is known to have worked. */
type Read = Readonly<{ kind: ReadKind; succeeded: boolean }>;

/** Words that make a query command describe the language, or itself, and read no data. */
const QUERY_HELP_WORDS = new Set(["schema", "reference", "examples", "help", "--help", "-h"]);

/**
 * A failure the CLI printed though the shell call ended well, as when its output is piped: the
 * start of its error document, which may be cut short, or the headline it writes beside it.
 * Only at a line's start, so a row that quotes an error is not one.
 */
const PRINTED_FAILURE =
  /^(?:\{\s*"ok"\s*:\s*false\s*,\s*"error"\s*:|(?:✖ )?Failed to (?:run statement|run query|query analytics|fetch dashboard)\b)/m;

/**
 * An answer only a query that ran prints: the start of its JSON, or the line its table comes
 * with. A chain that holds one read data, whatever else in it failed.
 */
const PRINTED_ANSWER =
  /^(?:\{\s*"(?:rows|currentPeriod|previousPeriod)"\s*:\s*\[|(?:✔ )?\d+ rows? in [\d.]+ms$|Current Period:$)/m;

function commandKindOf(words: readonly string[]): ReadKind | "other" {
  const [resource, verb, subverb] = words;
  if (resource === "query" || (resource === "analytics" && verb === "query")) {
    return words.some((word) => QUERY_HELP_WORDS.has(word)) ? "other" : "query";
  }
  if (resource !== "dashboard") return "other";
  const read = verb === "widget" ? subverb : verb;
  return read === "get" || read === "list" ? "definition" : "other";
}

function printsFailure(output: string): boolean {
  return (
    PRINTED_FAILURE.test(output) || readCliErrorDocument(parseCliJson(output)).kind === "error"
  );
}

/** The reads one part tried. A chain that printed no answer fails whole when any of it did. */
function readsOf(part: unknown): Read[] {
  const parsed = shellCallSchema.safeParse(part);
  if (!parsed.success) return [];
  const { state, input, errorText = "", output = errorText } = parsed.data;
  const result = parseCliToolResult(output);
  const invocations = findLangwatchInvocations(input.command);
  // Langy keeps a typed result of a chain's first command only: the rest say nothing either way.
  const seen = result && result.kind !== "text" ? invocations.slice(0, 1) : invocations;
  const printed = result?.kind === "text" ? result.text : output;
  const succeeded =
    PRINTED_ANSWER.test(printed) || (state === "output-available" && !printsFailure(printed));
  return seen.flatMap((words) => {
    const kind = commandKindOf(words);
    return kind === "other" ? [] : [{ kind, succeeded }];
  });
}

/**
 * Whether the turn tried to read the board and no read succeeded. A widget's definition holds
 * its queries and none of its numbers, so once a query was tried only a query counts. A turn
 * that tried no read answers false.
 */
export function hasOnlyFailedReads({ parts }: { parts: readonly unknown[] }): boolean {
  const reads = parts.flatMap(readsOf);
  const queries = reads.filter(({ kind }) => kind === "query");
  const counted = queries.length > 0 ? queries : reads;
  return counted.length > 0 && counted.every(({ succeeded }) => !succeeded);
}
