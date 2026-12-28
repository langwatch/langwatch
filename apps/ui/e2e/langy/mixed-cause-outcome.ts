/** Builds the outcome `mixed-cause-checks.ts` grades from what the stack stored. */

import { promises as fs } from "node:fs";
import * as path from "node:path";

import { CONFIG } from "./config";
import { partProse } from "./local-control-fixture";
import type { ColumnRun, LoopOutcome, LoopStep, RunCell } from "./mixed-cause-checks";
import { getWorkbenchState } from "./seed-optimization-workbench";
import { getSessionCookie, trpcQuery } from "./trpc";
import { api } from "./workbench-rest";

const LOG_DIR = path.resolve(import.meta.dirname, "scenario-logs");
/** How long a finished run's rows may take to become readable. */
const RESULTS_TIMEOUT_MS = 60_000;

type StoredPart = Record<string, unknown>;

interface StoredRun {
  runId: string;
  timestamps: { createdAt: number };
}

interface StoredResults {
  completeness?: { complete?: boolean };
  dataset: { index: number; targetId?: string | null; traceId?: string | null }[];
  evaluations: {
    index: number;
    targetId?: string | null;
    status: string;
    passed?: boolean | null;
  }[];
}

/** A table card as the markdown table it stands for, so its rows read like any other line. */
function tableText(part: StoredPart): string | null {
  const card = part.card as { columns?: unknown[]; rows?: unknown[][] } | undefined;
  if (part.type !== "langy-card" || !card?.columns || !card.rows) return null;
  return [card.columns, ...card.rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");
}

/** The words on a question card, which the user reads like any other line. */
function questionText(part: StoredPart): string | null {
  const { questions } = (part.input ?? {}) as { questions?: { question?: string }[] };
  if (part.type !== "tool-question" || !questions) return null;
  return questions.map(({ question }) => question ?? "").join("\n");
}

/** One stored part as a step, or none for a part that is neither words nor a command. */
export function stepOf(part: StoredPart): LoopStep[] {
  const text = partProse(part) ?? tableText(part) ?? questionText(part);
  if (text !== null) return [{ kind: "said", text }];
  const input = part.input as { command?: unknown; filePath?: string } | undefined;
  const command = input?.command ?? (input?.filePath && `read ${input.filePath}`);
  if (typeof command !== "string") return [];
  const answer = part.output ?? part.errorText ?? "";
  const output = typeof answer === "string" ? answer : JSON.stringify(answer);
  return [{ kind: "ran", command, output }];
}

async function readSteps(conversationId: string): Promise<LoopStep[]> {
  const { messages } = await trpcQuery<{ messages: { role: string; parts: StoredPart[] }[] }>({
    cookie: await getSessionCookie(),
    path: "langy.messages",
    input: { projectId: CONFIG.PROJECT_ID, conversationId },
  });
  return messages
    .filter(({ role }) => role === "assistant")
    .flatMap(({ parts }) => parts.flatMap(stepOf));
}

async function readResults({
  slug,
  runId,
}: {
  slug: string;
  runId: string;
}): Promise<StoredResults> {
  const deadline = Date.now() + RESULTS_TIMEOUT_MS;
  for (;;) {
    const results: StoredResults = await api({
      method: "GET",
      path: `/api/experiments/runs/${encodeURIComponent(runId)}/results?experimentSlug=${encodeURIComponent(slug)}`,
    });
    if (results.completeness?.complete) return results;
    if (Date.now() > deadline) throw new Error(`Run ${runId} never showed all of its results`);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

/** The columns one run scored. A cell whose trace an earlier run holds was carried over. */
function columnRunsOf({
  runId,
  results,
  seenTraces,
}: {
  runId: string;
  results: StoredResults;
  seenTraces: Set<string>;
}): ColumnRun[] {
  const columns = new Map<string, RunCell[]>();
  for (const { index, targetId, traceId } of results.dataset) {
    if (!targetId || (traceId && seenTraces.has(traceId))) continue;
    if (traceId) seenTraces.add(traceId);
    const verdict = results.evaluations.find(
      (evaluation) =>
        evaluation.index === index &&
        evaluation.targetId === targetId &&
        evaluation.status === "processed",
    );
    if (typeof verdict?.passed !== "boolean") continue;
    const cells = columns.get(targetId) ?? [];
    columns.set(targetId, [
      ...cells,
      { row: index, passed: verdict.passed, traceId: traceId ?? null },
    ]);
  }
  return [...columns].map(([targetId, cells]) => ({ runId, targetId, cells }));
}

export async function readColumnRuns(slug: string): Promise<ColumnRun[]> {
  const { runs }: { runs: StoredRun[] } = await api({
    method: "GET",
    path: `/api/experiments/runs?experimentSlug=${encodeURIComponent(slug)}&pageSize=50`,
  });
  const seenTraces = new Set<string>();
  const columnRuns: ColumnRun[] = [];
  for (const { runId } of runs.toSorted(
    (a, b) => a.timestamps.createdAt - b.timestamps.createdAt,
  )) {
    const results = await readResults({ slug, runId });
    columnRuns.push(...columnRunsOf({ runId, results, seenTraces }));
  }
  return columnRuns;
}

/** The serialized datasets, read once before the conversation and once after it. */
export async function readDatasets(slug: string): Promise<string> {
  return JSON.stringify((await getWorkbenchState(slug)).state.datasets);
}

export async function readLoopOutcome({
  slug,
  conversationId,
  baselineTargetId,
  datasetsBefore,
}: {
  slug: string;
  conversationId: string;
  baselineTargetId: string;
  datasetsBefore: string;
}): Promise<LoopOutcome> {
  const { state } = await getWorkbenchState(slug);
  return {
    baselineTargetId,
    steps: await readSteps(conversationId),
    runs: await readColumnRuns(slug),
    drafts: state.targets.flatMap(({ id, localPromptConfig }) => {
      const messages = (localPromptConfig as { messages?: { content: string }[] } | undefined)
        ?.messages;
      if (id === baselineTargetId || !messages) return [];
      return [{ targetId: id, text: messages.map(({ content }) => content).join("\n") }];
    }),
    datasets: { before: datasetsBefore, after: JSON.stringify(state.datasets) },
  };
}

/** Keeps the outcome beside the transcript, so it can be graded again without a new run. */
export async function saveLoopOutcome({
  slug,
  graded,
}: {
  slug: string;
  graded: Record<string, unknown>;
}): Promise<string> {
  await fs.mkdir(LOG_DIR, { recursive: true });
  const file = path.join(LOG_DIR, `mixed-cause-${slug}.json`);
  await fs.writeFile(file, JSON.stringify(graded, null, 2), "utf8");
  return file;
}
