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
type Call = Readonly<{ type: string; command: string; state: string; said: string }>;

/** Subcommands of `langwatch query` that describe the language and read no data. */
const QUERY_HELP_SUBCOMMANDS = new Set(["schema", "reference", "examples", "help"]);
const HELP_FLAGS = new Set(["--help", "-h"]);

/** Syntax that may run a query more than once, or hide where it starts: a loop, capture, script. */
const MAY_RUN_MORE =
  /(?:^|[\s;&|(])(?:for|while|until)\s[\s\S]*\bdo\b|`|\$\(|\b(?:ba|da|k|z)?sh\s+-\w*c\b/;
/** A capture or a `sh -c` script whose first word is the CLI. */
const HIDDEN_CALL =
  /(?:\$\(|`|\b(?:ba|da|k|z)?sh\s+(?:-\w+\s+)*-\w*c\s*['"])\s*(?:\S*\/)?(?:langwatch|lw)\s+(?:analytics\s+)?query\s/;
/** Setup that prints nothing before a call's last command: `cd`, `export`, `set`, `A=b`. */
const SETUP = /^\s*(?:(?:cd|export|set)\b|[A-Za-z_]\w*=)(?:(?!\$\()[^|&<>`()\\{}!])*$/;
const PREFIX_ASSIGNMENTS = /^\s*(?:[A-Za-z_]\w*=(?:(?!\$\()[^\s`])*\s+)+/;
const EXITS_ON_FAILURE = /^\s*set\s+(?:-\w*e|.*\berrexit\b)/;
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
 * call's exit; `not_plain` for any other call. A call that ended with no exit, killed or timed out,
 * failed; so did one whose failed setup could have stopped it only when the CLI said it failed.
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
  const guarded = setup.some((piece) => piece === "&&" || EXITS_ON_FAILURE.test(piece));
  if (guarded && EXIT_CODE.test(said) && !CLI_SAID_FAILED.test(said)) return "unconfirmed";
  return "failed";
}

/**
 * Whether the call's only read is its last command and the call ended with no exit, killed or
 * timed out: the read was still running. A part Langy re-typed kept its first command's end.
 */
function endedInItsRead({ type, command, state, said }: Call): boolean {
  if (type.startsWith("tool-langwatch.") || state === "output-available") return false;
  const last = piecesOf(syntaxOf(command)).at(-1) ?? "";
  return !EXIT_CODE.test(said) && findLangwatchInvocations(last).length === 1;
}

function readsOf(part: unknown): Read[] {
  const parsed = shellCallSchema.safeParse(part);
  if (!parsed.success) return [];
  const { type, state, input, errorText = "", output = errorText } = parsed.data;
  const command = shellLinesOf(input.command);
  const kinds = findLangwatchInvocations(command).map(readKindOf);
  const reads = kinds.filter((kind) => kind !== "other");
  const isTriedUnknown = MAY_RUN_MORE.test(syntaxOf(command));
  if (reads.length === 0) {
    const hidden = isTriedUnknown && HIDDEN_CALL.test(command);
    return hidden ? [{ kind: "query", outcome: "unconfirmed", isTriedUnknown }] : [];
  }
  const result = parseCliToolResult(output);
  const said = `${result?.kind === "text" ? result.text : output}\n${errorText}`;
  const call = { type, command, state, said };
  const plain = kinds.length === 1 && !isTriedUnknown ? plainOutcome(call) : "not_plain";
  const ended = !isTriedUnknown && reads.length === 1 && endedInItsRead(call);
  const unplain = ended ? "failed" : "unconfirmed";
  const outcome = plain === "not_plain" ? unplain : plain;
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
