/**
 * How a daily run's reads ended, from its turn's tool calls. A call that is one read, alone or
 * after silent setup, ends by its own exit; any other read is unconfirmed. A run whose every read
 * failed knows nothing of the day, so its empty answer is no quiet day.
 * @see modules/insight/adrs/004-daily-run.md
 */

import type { InsightRunQueryCounts } from "@langwatch/insight-contract";
import {
  findLangwatchInvocations,
  isSoleLangwatchInvocation,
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
type Outcome = "worked" | "failed" | "unconfirmed";
/** One read a call tried: how it ended, and whether the call may have run it more often. */
type Read = Readonly<{ kind: ReadKind; outcome: Outcome; isTriedUnknown: boolean }>;
/** A shell call's command, its state and what it printed. */
type Call = Readonly<{ command: string; state: string; said: string }>;

/** Subcommands of `langwatch query` that describe the language and read no data. */
const QUERY_HELP_SUBCOMMANDS = new Set(["schema", "reference", "examples", "help"]);
const HELP_FLAGS = new Set(["--help", "-h"]);

/** Syntax that may run a query more than once, or hide where it starts: a loop, capture, script. */
const MAY_RUN_MORE =
  /(?:^|[\s;&|(])(?:for|while|until)\s[\s\S]*\bdo\b|`|\$\(|\b(?:ba|da|k|z)?sh\s+-\w*c\b/;
/** A query command named anywhere in the raw text: root flags or a line join may come between. */
const NAMED_QUERY =
  /(?<![\w.-])(?:langwatch|lw)(?:@[\w.^~-]+)?(?:(?:[ \t]|\\\n)+--?[\w-]+)*(?:[ \t]|\\\n)+(?:analytics(?:[ \t]|\\\n)+)?query(?![\w-])(?!(?:[ \t]|\\\n)+(?:schema|reference|examples|help)\b)/g;
/** Setup that prints nothing before a call's last command: `cd`, `export`, `A=b`. */
const SETUP = /^\s*(?:(?:cd|export)\b|[A-Za-z_]\w*=)(?:(?!\$\()[^|&<>`()\\{}!])*$/;
const PREFIX_ASSIGNMENTS = /^\s*(?:[A-Za-z_]\w*=(?:(?!\$\()[^\s`])*\s+)+/;
/** What the CLI prints when it ran and failed: its error headline or its error document. */
const CLI_SAID_FAILED = /^(?:✖ )?(?:Error: |Failed to )|^\{\s*"ok"\s*:\s*false/m;
/** The exit a shell call that ran to its end reports beside its output. */
const EXIT_CODE = /exited with code \d+/;

function readKindOf(words: readonly string[]): ReadKind | "other" {
  const [resource, verb, subverb] = words;
  if (resource === "query" || (resource === "analytics" && verb === "query")) {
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

/** The quote a line leaves open after the one it opened in, and whether it ends in a comment. */
function scanLine(line: string, opened: string | null) {
  let quote = opened;
  const bare = line.replace(/\\./g, "");
  for (const [at, char] of [...bare].entries()) {
    const isComment = quote === null && char === "#" && /\s/.test(bare[at - 1] ?? " ");
    if (isComment) return { quote, isInComment: true };
    if (quote === null && (char === "'" || char === '"')) quote = char;
    else if (char === quote) quote = null;
  }
  return { quote, isInComment: false };
}

/**
 * The command as the shell reads its lines: whole-line comments dropped, and a backslash that
 * ends a line outside single quotes and comments joins the next, as POSIX removes both.
 */
function shellLinesOf(command: string): string {
  let quote: string | null = null;
  let joined = "";
  let isContinued = false;
  for (const line of command.split("\n")) {
    if (!isContinued && quote === null && line.trimStart().startsWith("#")) continue;
    const scanned = scanLine(line, quote);
    quote = scanned.quote;
    const endsInBackslash = /(?<!\\)\\(?:\\\\)*$/.test(line);
    isContinued = quote !== "'" && !scanned.isInComment && endsInBackslash;
    joined += isContinued ? line.slice(0, -1) : `${line}\n`;
  }
  return joined.slice(0, -1);
}

/** The call's shell syntax: quoted words emptied, keeping a capture a double quote holds. */
function syntaxOf(command: string): string {
  return command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (quoted) =>
    quoted.startsWith('"') && /`|\$\(/.test(quoted) ? quoted : "''",
  );
}

/** The call's commands split at `&&`, `;` and newlines, with the separators kept between. */
function piecesOf(syntax: string): string[] {
  return syntax.split(/(&&|;|\n)/).filter((piece) => piece.trim() !== "");
}

/**
 * How the call's one read ended, when the call is that read after silent setup at most: by the
 * call's exit, or failed when it ended with none; `not_plain` for any other call. After setup
 * joined by `&&` a failed exit is the read's only when the CLI said it failed.
 */
function plainOutcome({ command, state, said }: Call): Outcome | "not_plain" {
  const pieces = piecesOf(syntaxOf(command));
  // An assignment before the program, as in `PATH=$PWD/bin:$PATH langwatch`, sets its environment.
  const last = pieces.at(-1)?.replace(PREFIX_ASSIGNMENTS, "");
  const setup = pieces.slice(0, -1).filter((piece) => piece !== ";");
  if (last === undefined || !isSoleLangwatchInvocation(last)) return "not_plain";
  if (/\s--out\b/.test(last)) return "not_plain";
  if (!setup.every((piece) => piece === "&&" || SETUP.test(piece))) return "not_plain";
  if (state === "output-available") return "worked";
  const isQueryExit = !EXIT_CODE.test(said) || CLI_SAID_FAILED.test(said);
  return setup.includes("&&") && !isQueryExit ? "unconfirmed" : "failed";
}

function readsOf(part: unknown): Read[] {
  const parsed = shellCallSchema.safeParse(part);
  if (!parsed.success) return [];
  const { state, input, errorText = "", output = errorText } = parsed.data;
  const command = shellLinesOf(input.command);
  const kinds = findLangwatchInvocations(command).map(readKindOf);
  const found = kinds.filter((kind) => kind !== "other");
  // A query the parser missed, as after a comment's apostrophe, still counts, unconfirmed.
  const named = input.command.match(NAMED_QUERY)?.length ?? 0;
  const missed = named - found.filter((kind) => kind === "query").length;
  const reads = [...found, ...Array<ReadKind>(Math.max(missed, 0)).fill("query")];
  const isTriedUnknown = missed !== 0 || MAY_RUN_MORE.test(syntaxOf(command));
  const result = parseCliToolResult(output);
  const said = `${result?.kind === "text" ? result.text : output}\n${errorText}`;
  const plain =
    kinds.length === 1 && !isTriedUnknown ? plainOutcome({ command, state, said }) : "not_plain";
  const outcome = plain === "not_plain" ? "unconfirmed" : plain;
  return reads.map((kind) => ({ kind, outcome, isTriedUnknown }));
}

function tallyOf(reads: readonly Read[]) {
  const count = (outcome: Outcome) => reads.filter((read) => read.outcome === outcome).length;
  const isTriedUnknown = reads.some((read) => read.isTriedUnknown);
  return {
    tried: reads.length,
    failed: count("failed"),
    unconfirmed: count("unconfirmed"),
    isTriedUnknown,
  };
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
  const query = tallyOf(reads.filter((read) => read.kind === "query"));
  const counted = query.tried > 0 ? query : tallyOf(reads.filter((read) => read.kind !== "query"));
  const { isTriedUnknown, ...queries } = query;
  return {
    queries: isTriedUnknown ? { ...queries, isTriedUnknown } : queries,
    isEveryReadFailed:
      counted.tried > 0 && counted.failed === counted.tried && !counted.isTriedUnknown,
  };
}
