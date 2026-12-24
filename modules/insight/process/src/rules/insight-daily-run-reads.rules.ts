/**
 * How a daily run's reads ended, from the tool calls of its settled turn. A call that is one
 * read, alone or after silent setup, ends by its own exit; any other read is unconfirmed, for
 * its output cannot be told apart from the rest of the call's. A run whose every read failed
 * knows nothing of the day, so its empty answer is no quiet day.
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

/** Syntax that may run a query more than once, or where no command starts: loop, capture, script. */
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

function kindOf(words: readonly string[]): ReadKind | null {
  const [resource, verb, subverb] = words;
  if (resource === "query" || (resource === "analytics" && verb === "query")) {
    // Only the subcommand's place or a help flag asks for help: `--project help` names a project.
    const subcommand = resource === "query" ? verb : subverb;
    const asksHelp =
      QUERY_HELP_SUBCOMMANDS.has(subcommand ?? "") || words.some((word) => HELP_FLAGS.has(word));
    return asksHelp ? null : "query";
  }
  if (resource !== "dashboard") return null;
  const read = verb === "widget" ? subverb : verb;
  return read === "get" || read === "list" ? "definition" : null;
}

/** The command without its whole-line comments; a line inside quotes is kept. */
function withoutComments(command: string): string {
  let quote: string | null = null;
  return command
    .split("\n")
    .filter((line) => {
      const isComment = quote === null && line.trimStart().startsWith("#");
      for (const char of isComment ? "" : line.replace(/\\./g, "")) {
        if (quote === null && (char === "'" || char === '"')) quote = char;
        else if (char === quote) quote = null;
      }
      return !isComment;
    })
    .join("\n");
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
 * call's exit. Null for any other call. A call that ended with no exit, killed or timed out,
 * failed; so did one whose failed setup could have stopped it only when the CLI said it failed.
 */
function plainOutcome({ command, state, said }: Call): Outcome | null {
  const pieces = piecesOf(syntaxOf(command));
  // An assignment before the program, as in `PATH=$PWD/bin:$PATH langwatch`, sets its environment.
  const last = pieces.at(-1)?.replace(PREFIX_ASSIGNMENTS, "");
  const setup = pieces.slice(0, -1).filter((piece) => piece !== ";");
  if (last === undefined || !isSoleLangwatchInvocation(last) || /\s--out\b/.test(last)) return null;
  if (!setup.every((piece) => piece === "&&" || SETUP.test(piece))) return null;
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
  const command = withoutComments(input.command);
  const kinds = findLangwatchInvocations(command).map(kindOf);
  const reads = kinds.filter((kind) => kind !== null);
  const isTriedUnknown = MAY_RUN_MORE.test(syntaxOf(command));
  if (reads.length === 0) {
    const hidden = isTriedUnknown && HIDDEN_CALL.test(command);
    return hidden ? [{ kind: "query", outcome: "unconfirmed", isTriedUnknown }] : [];
  }
  const result = parseCliToolResult(output);
  const said = `${result?.kind === "text" ? result.text : output}\n${errorText}`;
  const call = { type, command, state, said };
  const plain = kinds.length === 1 && !isTriedUnknown ? plainOutcome(call) : null;
  const ended = !isTriedUnknown && reads.length === 1 && endedInItsRead(call);
  const outcome: Outcome = plain ?? (ended ? "failed" : "unconfirmed");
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
