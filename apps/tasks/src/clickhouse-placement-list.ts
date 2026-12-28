/**
 * Fills the lists that say which organizations a group may take to a placement, from a private
 * file of ids. It prints numbers only, never an id.
 * Spec: specs/private-dataplane/clickhouse-placement-moves.feature
 */
import { readFile } from "node:fs/promises";
import process from "node:process";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";

import {
  changePlacementDecisions,
  countPlacementDecisions,
  type PlacementDecision,
  type PlacementDecisionRequest,
} from "@langwatch/process-stores/placement-group";

import type { MoveOrganizationInput } from "./clickhouse-move-organization.ts";

const USAGE =
  "clickhouse-placement-list --list approved|held --file <path, or - for standard input> " +
  "[--reason <why>] [--remove] [--dry-run=false]. The file has one organization id per line";

interface PlacementListArguments extends Omit<PlacementDecisionRequest, "organizationIds"> {
  readonly file: string;
}

function decisionOf(list: string | undefined): PlacementDecision {
  if (list === "approved" || list === "held") return list;
  throw new Error(`Usage: ${USAGE}`);
}

/** The list task's flags. */
export function parsePlacementListArguments(args: readonly string[]): PlacementListArguments {
  const { values } = parseArgs({
    args: [...args],
    options: {
      list: { type: "string" },
      file: { type: "string" },
      reason: { type: "string" },
      remove: { type: "boolean", default: false },
      "dry-run": { type: "string", default: "true" },
    },
    strict: true,
  });
  const { file, reason, remove, "dry-run": dryRun } = values;
  const decision = decisionOf(values.list);
  if (!file) throw new Error(`--file names no file. Usage: ${USAGE}`);
  if (dryRun !== "true" && dryRun !== "false") {
    throw new Error(`--dry-run takes true or false. Usage: ${USAGE}`);
  }
  if (!remove && !reason?.trim()) {
    throw new Error(`--reason says why they are on the list. Usage: ${USAGE}`);
  }
  return {
    file,
    decision,
    action: remove ? "remove" : "add",
    reason: reason?.trim() ?? "",
    isPlan: dryRun === "true",
  };
}

/** The ids of a file, each once. A line that is no id is refused by its number, never quoted. */
function idsOf(content: string): { ids: readonly string[]; repeated: number } {
  const lines = content.split("\n").map((line) => line.trim());
  const wrong = lines.findIndex((line) => line !== "" && !/^[\w-]+$/.test(line));
  if (wrong !== -1) {
    throw new Error(`Line ${wrong + 1} of the file is not one organization id. Usage: ${USAGE}`);
  }
  const written = lines.filter((line) => line !== "");
  const ids = [...new Set(written)];
  if (ids.length === 0) throw new Error("The file has no organization id");
  return { ids, repeated: written.length - ids.length };
}

export async function clickhousePlacementList({
  input: { connections },
  args,
  output = process.stdout,
}: {
  input: MoveOrganizationInput;
  args: readonly string[];
  output?: { write: (line: string) => unknown };
}): Promise<void> {
  const { file, ...asked } = parsePlacementListArguments(args);
  const { database } = connections;
  if (!database) throw new Error("This task needs DATABASE_URL to read and write the lists");
  const { ids, repeated } = idsOf(
    file === "-" ? await text(process.stdin) : await readFile(file, "utf8"),
  );
  const { client } = database;

  const request = { ...asked, organizationIds: ids };
  const { known, changed, unchanged } = await changePlacementDecisions({ client, request });
  const now = await countPlacementDecisions({ client });

  const isAdded = asked.action === "add";
  const lines = [
    `In the file: ${ids.length} organizations, ${repeated} repeated lines`,
    `Not an organization, left out: ${ids.length - known}`,
    `${isAdded ? "Added to" : "Taken off"} the ${asked.decision} list: ${asked.isPlan ? 0 : changed} of ${changed}`,
    `${isAdded ? "Already on" : "Not on"} the ${asked.decision} list: ${unchanged}`,
    `The lists now: ${now.approved} approved, ${now.held} held, ${now.both} on both, which stay`,
    `Held, but a placement serves them already: ${now.heldThere}`,
    `A group may take ${now.mayMove} organizations now`,
    ...(asked.isPlan ? ["dry run: nothing was written"] : []),
  ];
  output.write(`${lines.join("\n")}\n`);
}
