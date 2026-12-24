/**
 * Whether a daily run read anything, from the tool calls of its settled turn. A run whose every
 * read failed knows nothing of the day, so its empty answer is no quiet day. A read ends by its
 * call's exit, or by the whole documents the CLI printed; what neither settles is unconfirmed.
 * @see modules/insight/adrs/004-daily-run.md
 */

import { readCliErrorDocument } from "@langwatch/handled-error/langwatch-handled-error";
import type { InsightRunQueryCounts } from "@langwatch/insight-contract";
import {
  findLangwatchInvocations,
  isSoleLangwatchInvocation,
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
type ShellCall = z.infer<typeof shellCallSchema>;

type ReadKind = "query" | "definition";
/** How a read ended; `unknown` when neither its exit nor a whole document says. */
type ReadOutcome = "worked" | "failed" | "unknown";
type Invocation = Readonly<{ kind: ReadKind; printsDocument: boolean }>;
/** The reads of one kind a call tried, and how many of them are known to have failed or worked. */
type Tally = Readonly<{ tried: number; failed: number; worked: number }>;
type CallReads = Readonly<{ query: Tally; definition: Tally }>;

const NONE: Tally = { tried: 0, failed: 0, worked: 0 };

/** Subcommands of `langwatch query` that describe the language and read no data. */
const QUERY_HELP_SUBCOMMANDS = new Set(["schema", "reference", "examples", "help"]);
const HELP_FLAGS = new Set(["--help", "-h"]);
const FORMAT_FLAGS = new Set(["--format", "-f"]);

/** A loop in the call: it runs its body's queries an unknown number of times. */
const LOOP = /(?:^|[\s;&|(])(?:for|while|until)\s[\s\S]*\bdo\b/;
/** Quoted words, as a statement: what they hold is no shell syntax. */
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
/** Shell syntax that sends output elsewhere than the call's: a pipe, a redirect, a capture. */
const OUTPUT_ELSEWHERE = /(?<!\|)\|(?!\|)|>|`|\$\(/;

/** A document the output holds, by what it says of a read. */
type Printed = "failed" | "answer" | "object" | "cut";

function commandKindOf(words: readonly string[]): ReadKind | "other" {
  const [resource, verb, subverb] = words;
  const isQuery = resource === "query" || (resource === "analytics" && verb === "query");
  if (isQuery) {
    // Only the subcommand's place or a help flag asks for help: `--project help` names a project.
    const subcommand = resource === "query" ? verb : subverb;
    const asksHelp =
      QUERY_HELP_SUBCOMMANDS.has(subcommand ?? "") || words.some((word) => HELP_FLAGS.has(word));
    return asksHelp ? "other" : "query";
  }
  if (resource !== "dashboard") return "other";
  const read = verb === "widget" ? subverb : verb;
  return read === "get" || read === "list" ? "definition" : "other";
}

/** Whether the command asked for JSON, so that it prints a document whether it works or fails. */
function asksForJson(words: readonly string[]): boolean {
  return words.some(
    (word, index) =>
      word === "--format=json" || (FORMAT_FLAGS.has(word) && words[index + 1] === "json"),
  );
}

function invocationsOf(command: string): Invocation[] {
  return findLangwatchInvocations(command).flatMap((words): Invocation[] => {
    const kind = commandKindOf(words);
    return kind === "other" ? [] : [{ kind, printsDocument: asksForJson(words) }];
  });
}

function printedOf(document: unknown): Printed {
  if (readCliErrorDocument(document).kind === "error") return "failed";
  if (typeof document !== "object" || document === null || Array.isArray(document)) return "object";
  const { rows, currentPeriod } = document as Record<string, unknown>;
  return Array.isArray(rows) || Array.isArray(currentPeriod) ? "answer" : "object";
}

/**
 * The documents an output holds, in order, each starting a line. One that opens and never
 * closes was cut short: it says nothing of how its read ended.
 */
function documentsOf(output: string): Printed[] {
  return output.split(/^(?=[{[])/m).flatMap((segment): Printed[] => {
    if (!/^[{[]/.test(segment)) return [];
    const document = parseCliJson(segment);
    if (document === null) return /^\{\s*"/.test(segment) ? ["cut"] : [];
    return [printedOf(document)];
  });
}

function count(printed: readonly Printed[], kind: Printed): number {
  return printed.filter((each) => each === kind).length;
}

function tallyOf(outcome: ReadOutcome): Tally {
  return { tried: 1, failed: outcome === "failed" ? 1 : 0, worked: outcome === "worked" ? 1 : 0 };
}

function withKind(kind: ReadKind, tally: Tally): CallReads {
  return kind === "query" ? { query: tally, definition: NONE } : { query: NONE, definition: tally };
}

/** One plain invocation: its exit says how it ended, unless it printed its own failure. */
function plainOutcome({ state, printed }: { state: string; printed: Printed[] }): ReadOutcome {
  if (state === "output-error" || printed.includes("failed")) return "failed";
  return state === "output-available" ? "worked" : "unknown";
}

/**
 * A call Langy re-typed by its first command kept that command's result alone: it ended by the
 * call's exit, and the rest of the chain is unknown.
 */
function retypedReads({ call, invocations }: { call: ShellCall; invocations: Invocation[] }) {
  return invocations.map(({ kind }, index): CallReads => {
    if (index > 0) return withKind(kind, { tried: 1, failed: 0, worked: 0 });
    return withKind(kind, tallyOf(plainOutcome({ state: call.state, printed: [] })));
  });
}

/**
 * Whether every query that ran printed one document to the call's output: each asked for JSON,
 * none in a loop or sending its output elsewhere. The documents then count the queries tried.
 */
function printsOneDocumentEach({ command, queries }: { command: string; queries: Invocation[] }) {
  const syntax = command.replace(QUOTED, "");
  return (
    queries.every((query) => query.printsDocument) &&
    !OUTPUT_ELSEWHERE.test(syntax) &&
    !LOOP.test(syntax)
  );
}

/**
 * Several reads, or one whose exit something hid: only the documents settle them. A loop runs
 * a query that prints no document when it works an unknown number of times: one more unknown.
 */
function scriptReads({
  command,
  invocations,
  printed,
}: {
  command: string;
  invocations: Invocation[];
  printed: Printed[];
}): CallReads {
  const queries = invocations.filter(({ kind }) => kind === "query");
  const failed = count(printed, "failed");
  const cut = count(printed, "cut");
  if (queries.length === 0) {
    const worked = count(printed, "object") + count(printed, "answer");
    const tried = Math.max(invocations.length, failed + worked + cut);
    return { query: NONE, definition: { tried, failed, worked } };
  }
  const worked = count(printed, "answer");
  if (printsOneDocumentEach({ command, queries })) {
    return {
      query: { tried: Math.max(1, failed + worked + cut), failed, worked },
      definition: NONE,
    };
  }
  const isLoop = LOOP.test(command.replace(QUOTED, ""));
  const looped = isLoop ? queries.filter((query) => !query.printsDocument).length : 0;
  const tried = Math.max(queries.length, failed + worked + cut + looped);
  return { query: { tried, failed, worked }, definition: NONE };
}

function readsOf(part: unknown): CallReads[] {
  const parsed = shellCallSchema.safeParse(part);
  if (!parsed.success) return [];
  const call = parsed.data;
  const { type, state, input, errorText = "", output = errorText } = call;
  const invocations = invocationsOf(input.command);
  if (invocations.length === 0) return [];
  const result = parseCliToolResult(output);
  const keptFirstOnly = result ? result.kind !== "text" : type.startsWith("tool-langwatch.");
  const isPlain = invocations.length === 1 && isSoleLangwatchInvocation(input.command);
  if (keptFirstOnly && !isPlain) return retypedReads({ call, invocations });
  const printed = documentsOf(result?.kind === "text" ? result.text : output);
  if (isPlain) return [withKind(invocations[0]!.kind, tallyOf(plainOutcome({ state, printed })))];
  return [scriptReads({ command: input.command, invocations, printed })];
}

function sum(tallies: readonly Tally[]): Tally {
  return tallies.reduce(
    (total, each) => ({
      tried: total.tried + each.tried,
      failed: total.failed + each.failed,
      worked: total.worked + each.worked,
    }),
    NONE,
  );
}

/**
 * How the turn's reads ended. A widget's definition holds its queries and none of its numbers,
 * so once a query was tried only a query counts: `isEveryReadFailed` is then true when every
 * query failed. A turn that tried no read, or one whose result is unknown, is not.
 */
export function readsOfRun({ parts }: { parts: readonly unknown[] }): {
  queries: InsightRunQueryCounts;
  isEveryReadFailed: boolean;
} {
  const reads = parts.flatMap(readsOf);
  const query = sum(reads.map((each) => each.query));
  const counted = query.tried > 0 ? query : sum(reads.map((each) => each.definition));
  const { tried, failed, worked } = query;
  return {
    queries: { tried, failed, unconfirmed: tried - failed - worked },
    isEveryReadFailed: counted.tried > 0 && counted.failed === counted.tried,
  };
}

/** Whether the turn tried to read the board and every read failed; see {@link readsOfRun}. */
export function hasOnlyFailedReads({ parts }: { parts: readonly unknown[] }): boolean {
  return readsOfRun({ parts }).isEveryReadFailed;
}
