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
/** Where an invocation prints: one document, text (rows, a table, JSON lines) or a file. */
type Prints = "document" | "text" | "file";
type Invocation = Readonly<{ kind: ReadKind | "other"; prints: Prints; printsRows: boolean }>;
type Read = Invocation & Readonly<{ kind: ReadKind }>;
/** The reads of one kind a call tried, and how many are known to have failed or worked. */
type Tally = Readonly<{ tried: number; failed: number; worked: number; isTriedUnknown: boolean }>;
type CallReads = Readonly<{ query: Tally; definition: Tally }>;

const NONE: Tally = { tried: 0, failed: 0, worked: 0, isTriedUnknown: false };

/** Subcommands of `langwatch query` that describe the language and read no data. */
const QUERY_HELP_SUBCOMMANDS = new Set(["schema", "reference", "examples", "help"]);
const HELP_FLAGS = new Set(["--help", "-h"]);
const FORMAT_FLAGS = new Set(["--format", "-f"]);

/** A loop in the call: it runs its body's queries an unknown number of times. */
const LOOP = /(?:^|[\s;&|(])(?:for|while|until)\s[\s\S]*\bdo\b/;
/** Shell syntax that sends output elsewhere than the call's: a pipe, a redirect, a capture. */
const OUTPUT_ELSEWHERE = /(?<!\|)\|(?!\|)|>|`|\$\(/;
/** Where one command ends and the next starts. */
const COMMAND_BREAK = /&&|\|\||[;&|\n(){}]/;
/** Shell words before a command, and commands that print nothing a read could be taken for. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "time"]);
const SILENT = new Set(["cd", "export", "set", "unset", "true", "false", ":", "sleep", "exit"]);
const SILENT_END = new Set(["fi", "done", "esac"]);
/** Setup that prints nothing before a call's last command: `cd`, `export`, `set`, `A=b`. */
const SETUP = /^\s*(?:#.*|(?:(?:cd|export|set)\b|[A-Za-z_]\w*=)(?:(?!\$\()[^|&<>`()\\{}!])*)$/;
const EXITS_ON_FAILURE = /^\s*set\s+(?:-\w*e|.*\berrexit\b)/;
/** What the CLI prints when it ran and failed: its error headline. */
const CLI_ERROR_LINE = /^(?:✖ )?Error: /m;
/** A capture or a `sh -c` script whose first word is the CLI. */
const HIDDEN_CALL =
  /(?:\$\(|`|(?:^|[\s;&|])(?:\S*\/)?(?:ba|da|k|z)?sh\s+(?:-\w+\s+)*-\w*c\s*['"])(?=\s*(?:\S*\/)?(?:langwatch|lw)\s)/g;
const COMMENT = /(?:^|\s)#[^\n]*/g;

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

function formatOf(words: readonly string[]): string | undefined {
  const at = words.findIndex((word) => FORMAT_FLAGS.has(word));
  if (at !== -1) return words[at + 1];
  return words.find((word) => word.startsWith("--format="))?.slice("--format=".length);
}

function printsOf(words: readonly string[]): Prints {
  if (words.some((word) => word === "--out" || word.startsWith("--out="))) return "file";
  return formatOf(words) === "json" ? "document" : "text";
}

/** Every `langwatch` invocation of a command, a read or not, in order. */
function invocationsOf(command: string): Invocation[] {
  return findLangwatchInvocations(command).map((words) => ({
    kind: commandKindOf(words),
    prints: printsOf(words),
    printsRows: formatOf(words) === "jsonl",
  }));
}

function isRead(invocation: Invocation): invocation is Read {
  return invocation.kind !== "other";
}

/** The call's shell syntax: quoted words emptied, keeping a capture a double quote holds. */
function syntaxOf(command: string): string {
  return command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (quoted) =>
    quoted.startsWith('"') && /`|\$\(/.test(quoted) ? quoted : "''",
  );
}

function isSilent(command: string): boolean {
  const words = command.trim().split(/\s+/);
  const first = words.find((word) => !KEYWORDS.has(word) && !/^[A-Za-z_]\w*=/.test(word));
  if (first === undefined || first === "" || first.startsWith("#")) return true;
  return SILENT.has(first) || SILENT_END.has(first) || first === "for" || first === "case";
}

/** Whether only the CLI prints in this call: every other command is silent setup. */
function isOnlyCliPrinting(syntax: string): boolean {
  return syntax
    .split(COMMAND_BREAK)
    .every((command) => isSilent(command) || findLangwatchInvocations(command).length > 0);
}

type CallShape = Readonly<{ kind: "plain"; guarded: boolean } | { kind: "script" }>;

/**
 * One read as the call's last command, after silent setup at most: its exit is the call's.
 * `guarded` when a failed setup could have stopped it, so a failed exit may not be its own.
 */
function callShapeOf(command: string): CallShape {
  const pieces = syntaxOf(command).split(/(&&|;|\n)/);
  const commands = pieces.filter((piece, index) => index % 2 === 0 && piece.trim() !== "");
  const last = commands.pop();
  if (last === undefined || !isSoleLangwatchInvocation(last)) return { kind: "script" };
  if (!commands.every((setup) => SETUP.test(setup))) return { kind: "script" };
  const isAndChained = pieces.slice(0, pieces.lastIndexOf(last)).includes("&&");
  const guarded = isAndChained || commands.some((setup) => EXITS_ON_FAILURE.test(setup));
  return { kind: "plain", guarded };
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
  return {
    tried: 1,
    failed: outcome === "failed" ? 1 : 0,
    worked: outcome === "worked" ? 1 : 0,
    isTriedUnknown: false,
  };
}

function withKind(kind: ReadKind, tally: Tally): CallReads {
  return kind === "query" ? { query: tally, definition: NONE } : { query: NONE, definition: tally };
}

/** How a document ends the read that printed it; a definition's is any whole document. */
function outcomeOf({ kind, printed }: { kind: ReadKind; printed: Printed | undefined }) {
  if (printed === "failed") return "failed";
  if (printed === "answer" || (kind === "definition" && printed === "object")) return "worked";
  return "unknown";
}

/** A plain read ends by its exit; a guarded one only when the CLI said it failed. */
function plainOutcome({
  state,
  guarded,
  output,
}: {
  state: string;
  guarded: boolean;
  output: string;
}): ReadOutcome {
  if (state === "output-available") return "worked";
  if (state !== "output-error") return "unknown";
  const saidSo = documentsOf(output).includes("failed") || CLI_ERROR_LINE.test(output);
  return guarded && !saidSo ? "unknown" : "failed";
}

/**
 * A call Langy re-typed by its first command kept that command's result alone: it ended by the
 * call's exit, and the rest of the chain is unknown.
 */
function retypedReads({ call, reads }: { call: ShellCall; reads: Read[] }): CallReads[] {
  return reads.map(({ kind }, index) => {
    if (index > 0) return withKind(kind, tallyOf("unknown"));
    return withKind(kind, tallyOf(plainOutcome({ state: call.state, guarded: false, output: "" })));
  });
}

/** Each document belongs to the next invocation that prints one; one past the last never ran. */
function positionalReads({
  invocations,
  printed,
}: {
  invocations: Invocation[];
  printed: Printed[];
}): CallReads[] {
  let next = 0;
  return invocations.flatMap((invocation): CallReads[] => {
    const own = invocation.prints === "document" ? printed[next++] : undefined;
    if (!isRead(invocation)) return [];
    if (invocation.prints === "document" && own === undefined) return [];
    return [withKind(invocation.kind, tallyOf(outcomeOf({ kind: invocation.kind, printed: own })))];
  });
}

/** A loop runs its queries an unknown number of times, unless each printed one document. */
function loopReads({ reads, printed }: { reads: Read[]; printed: Printed[] }): CallReads {
  const failed = count(printed, "failed");
  const worked = count(printed, "answer");
  if (reads.every((read) => read.kind === "query" && read.prints === "document")) {
    return {
      query: { tried: printed.length, failed, worked, isTriedUnknown: false },
      definition: NONE,
    };
  }
  const unsettled = Math.max(1, reads.filter((read) => read.prints !== "document").length);
  const tried = failed + worked + unsettled;
  return { query: { tried, failed, worked, isTriedUnknown: true }, definition: NONE };
}

/** A loop whose queries did not each print one document: how many ran is not known. */
function unknownLoopReads(reads: readonly Read[]): CallReads {
  const tallyOfKind = (kind: ReadKind): Tally => {
    const tried = reads.filter((read) => read.kind === kind).length;
    return { ...NONE, tried, isTriedUnknown: tried > 0 };
  };
  return { query: tallyOfKind("query"), definition: tallyOfKind("definition") };
}

/**
 * Several reads, or one whose exit something hid: only the documents settle them, and only when
 * the CLI alone printed to the call's output. Whatever they do not settle is unknown.
 */
function scriptReads({
  command,
  invocations,
  printed,
}: {
  command: string;
  invocations: Invocation[];
  printed: Printed[];
}): CallReads[] {
  const syntax = syntaxOf(command).replace(/\s2>&1/g, "");
  const reads = invocations.filter(isRead);
  const isOwnOutput =
    !OUTPUT_ELSEWHERE.test(syntax) &&
    isOnlyCliPrinting(syntax) &&
    !invocations.some((invocation) => invocation.printsRows);
  const isQueriesOnly = invocations.every(({ kind }) => kind === "query");
  if (LOOP.test(syntax)) {
    return [isOwnOutput && isQueriesOnly ? loopReads({ reads, printed }) : unknownLoopReads(reads)];
  }
  const unknown = reads.map(({ kind }) => withKind(kind, tallyOf("unknown")));
  if (!isOwnOutput) return unknown;
  if (invocations.every(({ prints }) => prints !== "text")) {
    return positionalReads({ invocations, printed });
  }
  if (!isQueriesOnly) return unknown;
  const failed = count(printed, "failed");
  const worked = count(printed, "answer");
  const tried = Math.max(reads.length, failed + worked);
  return [{ query: { tried, failed, worked, isTriedUnknown: false }, definition: NONE }];
}

/** A query the call visibly holds where no command starts, in a capture or a `sh -c` script. */
function hiddenReads(command: string): CallReads[] {
  const text = command.replace(COMMENT, "");
  const isHidden = [...text.matchAll(HIDDEN_CALL)].some(
    (match) => invocationsOf(text.slice(match.index + match[0].length))[0]?.kind === "query",
  );
  return isHidden ? [withKind("query", tallyOf("unknown"))] : [];
}

function readsOf(part: unknown): CallReads[] {
  const parsed = shellCallSchema.safeParse(part);
  if (!parsed.success) return [];
  const call = parsed.data;
  const { type, state, input, errorText = "", output = errorText } = call;
  const invocations = invocationsOf(input.command);
  const reads = invocations.filter(isRead);
  if (reads.length === 0) return hiddenReads(input.command);
  const result = parseCliToolResult(output);
  const keptFirstOnly = result ? result.kind !== "text" : type.startsWith("tool-langwatch.");
  const shape: CallShape =
    invocations.length === 1 ? callShapeOf(input.command) : { kind: "script" };
  const text = result?.kind === "text" ? result.text : output;
  if (shape.kind === "plain") {
    const outcome = plainOutcome({ state, output: text, guarded: shape.guarded });
    return [withKind(reads[0]!.kind, tallyOf(outcome))];
  }
  if (keptFirstOnly) return retypedReads({ call, reads });
  return scriptReads({ command: input.command, invocations, printed: documentsOf(text) });
}

function sum(tallies: readonly Tally[]): Tally {
  return tallies.reduce(
    (total, each) => ({
      tried: total.tried + each.tried,
      failed: total.failed + each.failed,
      worked: total.worked + each.worked,
      isTriedUnknown: total.isTriedUnknown || each.isTriedUnknown,
    }),
    NONE,
  );
}

/**
 * How the turn's reads ended. A widget's definition holds its queries and none of its numbers,
 * so once a query was tried only a query counts: `isEveryReadFailed` is then true when every
 * query is known to have failed. A turn that tried no read, or one not settled, is not.
 */
export function readsOfRun({ parts }: { parts: readonly unknown[] }): {
  queries: InsightRunQueryCounts;
  isEveryReadFailed: boolean;
} {
  const reads = parts.flatMap(readsOf);
  const query = sum(reads.map((each) => each.query));
  const counted = query.tried > 0 ? query : sum(reads.map((each) => each.definition));
  const { tried, failed, worked, isTriedUnknown } = query;
  return {
    queries: {
      tried,
      failed,
      unconfirmed: tried - failed - worked,
      ...(isTriedUnknown ? { isTriedUnknown } : {}),
    },
    isEveryReadFailed:
      counted.tried > 0 && counted.failed === counted.tried && !counted.isTriedUnknown,
  };
}

/** Whether the turn tried to read the board and every read failed; see {@link readsOfRun}. */
export function hasOnlyFailedReads({ parts }: { parts: readonly unknown[] }): boolean {
  return readsOfRun({ parts }).isEveryReadFailed;
}
