/**
 * The Models Usage read as pure rules: which ledger rows count, the public name of a ledger model,
 * what one row stands for, and how grouped rows fold into the page's total and tables.
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import {
  PII_REDACTION_REQUEST_TYPE,
  PII_REDACTION_SPEND_MODEL,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { GatewayLangWatchModelsUsage } from "@langwatch/gateway-contract";
import { nanoUsdToDecimalString } from "@langwatch/gateway-contract";
import {
  INSTANT_EVAL_JUDGE_ROUTED_SPEND_MODEL,
  INSTANT_EVAL_REQUEST_TYPE,
  INSTANT_EVAL_SCENARIO_JUDGE_SPEND_MODEL,
  INSTANT_EVAL_SPEND_MODEL,
  LANGWATCH_MODELS_REQUEST_TYPE,
} from "@langwatch/instant-eval-judge-contract";
import {
  findLangWatchHostedModel,
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_EVALS_MODEL_ID,
  LANGWATCH_HOSTED_MODELS,
  LANGWATCH_JUDGE_MODEL_ID,
  LANGWATCH_PII_MODEL_ID,
} from "@langwatch/model-provider-contract";

import type { LangWatchModelsSpendGroup } from "../repositories/gateway-langwatch-models-spend.repository.ts";

/**
 * The request types the page counts: in-app calls, PII redaction, and API calls to LangWatch
 * models, paid from credits or invoiced. The customer's own decision model is not charged.
 */
export const LANGWATCH_MODELS_REQUEST_TYPES: readonly string[] = [
  INSTANT_EVAL_REQUEST_TYPE,
  PII_REDACTION_REQUEST_TYPE,
  LANGWATCH_MODELS_REQUEST_TYPE,
];

/**
 * Ledger names written before and after the rename, so merge order does not matter. The ledger's
 * `langwatch-evals-preview` (dash) was the Instant model; the public `langwatch/evals-preview`
 * (slash) is Evals.
 */
const LEDGER_NAME_TO_PUBLIC_ID: ReadonlyMap<string, string> = new Map([
  [INSTANT_EVAL_SPEND_MODEL, LANGWATCH_DECISION_MODEL_ID],
  ["langwatch-instant-preview", LANGWATCH_DECISION_MODEL_ID],
  ["langwatch-evals-preview", LANGWATCH_DECISION_MODEL_ID],
  ["jev", LANGWATCH_DECISION_MODEL_ID],
  [INSTANT_EVAL_JUDGE_ROUTED_SPEND_MODEL, LANGWATCH_EVALS_MODEL_ID],
  ["langwatch-judge", LANGWATCH_EVALS_MODEL_ID],
  [INSTANT_EVAL_SCENARIO_JUDGE_SPEND_MODEL, LANGWATCH_JUDGE_MODEL_ID],
  ["langwatch-judge-preview", LANGWATCH_JUDGE_MODEL_ID],
  [PII_REDACTION_SPEND_MODEL, LANGWATCH_PII_MODEL_ID],
  ["pii-redaction-model", LANGWATCH_PII_MODEL_ID],
]);

/** The public id of a ledger model name; a name nothing maps is kept as it is. */
export function publicModelOfLedgerName(ledgerName: string): string {
  return (
    LEDGER_NAME_TO_PUBLIC_ID.get(ledgerName) ??
    findLangWatchHostedModel(ledgerName)?.id ??
    ledgerName
  );
}

function metadataSection({ metadata, key }: { metadata: string; key: string }): unknown {
  try {
    const parsed: unknown = JSON.parse(metadata);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    return (parsed as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function countAt({ section, field }: { section: unknown; field: string }): number {
  if (typeof section !== "object" || section === null) return 0;
  const value = (section as Record<string, unknown>)[field];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

/**
 * What one row stands for: a run or search row carries how many requests it made, at least one;
 * a PII row is one call.
 */
export function callsOfLedgerRow({
  requestType,
  metadata,
}: {
  requestType: string;
  metadata: string;
}): number {
  if (requestType !== INSTANT_EVAL_REQUEST_TYPE) return 1;
  const requests = countAt({
    section: metadataSection({ metadata, key: "instant_eval" }),
    field: "requests",
  });
  return Math.max(1, requests);
}

/** The characters a PII row masked, from its metadata. */
export function charactersOfLedgerRow({ metadata }: { metadata: string }): number {
  return countAt({
    section: metadataSection({ metadata, key: PII_REDACTION_REQUEST_TYPE }),
    field: "characters",
  });
}

/** One confirmed row of a counted request type, as the memory twin groups it. */
export type LangWatchModelsLedgerRow = Readonly<{
  day: string;
  model: string;
  requestType: string;
  projectId: string;
  inputTokens: number;
  costNanoUsd: number;
  metadata: string;
}>;

/** Rows summed per day, model, request type and project: the statement's own grouping. */
export function groupedLedgerRows(
  rows: readonly LangWatchModelsLedgerRow[],
): LangWatchModelsSpendGroup[] {
  const groups = new Map<string, LangWatchModelsSpendGroup>();
  for (const row of rows) {
    const key = [row.day, row.model, row.requestType, row.projectId].join("\u0000");
    const before = groups.get(key);
    groups.set(key, {
      day: row.day,
      model: row.model,
      requestType: row.requestType,
      projectId: row.projectId,
      calls:
        (before?.calls ?? 0) +
        callsOfLedgerRow({ requestType: row.requestType, metadata: row.metadata }),
      inputTokens: (before?.inputTokens ?? 0) + row.inputTokens,
      characters: (before?.characters ?? 0) + charactersOfLedgerRow({ metadata: row.metadata }),
      costNanoUsd: (before?.costNanoUsd ?? 0n) + BigInt(row.costNanoUsd),
    });
  }
  return [...groups.values()];
}

type Volume = { unit: "input_tokens" | "characters"; amount: number };

type Tally = { calls: number; nanoUsd: bigint };

const CATALOGUE_ORDER: ReadonlyMap<string, number> = new Map(
  LANGWATCH_HOSTED_MODELS.map((model, index) => [model.id, index]),
);

function catalogueRank({ model }: { model: string }): number {
  return CATALOGUE_ORDER.get(model) ?? LANGWATCH_HOSTED_MODELS.length;
}

function byCatalogue(left: string, right: string): number {
  const ranked = catalogueRank({ model: left }) - catalogueRank({ model: right });
  return ranked !== 0 ? ranked : left.localeCompare(right);
}

function volumeOf({ group }: { group: LangWatchModelsSpendGroup }): Volume {
  return group.requestType === PII_REDACTION_REQUEST_TYPE
    ? { unit: "characters", amount: group.characters }
    : { unit: "input_tokens", amount: group.inputTokens };
}

function add({
  tallies,
  key,
  group,
}: {
  tallies: Map<string, Tally>;
  key: string;
  group: LangWatchModelsSpendGroup;
}): void {
  const before = tallies.get(key) ?? { calls: 0, nanoUsd: 0n };
  tallies.set(key, {
    calls: before.calls + group.calls,
    nanoUsd: before.nanoUsd + group.costNanoUsd,
  });
}

/**
 * Folds grouped rows into the page's read. Every figure sums integer nano-USD, and the decimal
 * string comes last, so the total, the bars and both tables add up to the same number. Our own
 * cost is not a field of a group, so it cannot reach the output.
 */
export function foldLangWatchModelsSpend({
  groups,
  coverage,
  projectNames,
}: {
  groups: readonly LangWatchModelsSpendGroup[];
  coverage: "organization" | "visible_projects";
  projectNames: ReadonlyMap<string, string>;
}): GatewayLangWatchModelsUsage {
  const days = new Map<string, Tally>();
  const models = new Map<string, Tally & { volume: Volume }>();
  const projects = new Map<string, Tally>();
  let totalNanoUsd = 0n;
  let totalCalls = 0;

  for (const group of groups) {
    const model = publicModelOfLedgerName(group.model);
    const volume = volumeOf({ group });
    totalNanoUsd += group.costNanoUsd;
    totalCalls += group.calls;
    add({ tallies: days, key: `${group.day}\u0000${model}`, group });
    add({ tallies: projects, key: group.projectId, group });
    const modelKey = `${model}\u0000${volume.unit}`;
    const before = models.get(modelKey);
    models.set(modelKey, {
      calls: (before?.calls ?? 0) + group.calls,
      nanoUsd: (before?.nanoUsd ?? 0n) + group.costNanoUsd,
      volume: { unit: volume.unit, amount: (before?.volume.amount ?? 0) + volume.amount },
    });
  }

  return {
    coverage,
    totalUsd: nanoUsdToDecimalString(totalNanoUsd),
    totalCalls,
    byDay: [...days.entries()]
      .map(([key, tally]) => {
        const [day = "", model = ""] = key.split("\u0000");
        return { day, model, usd: nanoUsdToDecimalString(tally.nanoUsd), calls: tally.calls };
      })
      .toSorted(
        (left, right) => left.day.localeCompare(right.day) || byCatalogue(left.model, right.model),
      ),
    byModel: [...models.entries()]
      .toSorted(([left], [right]) => byCatalogue(modelOf({ key: left }), modelOf({ key: right })))
      .map(([key, tally]) => ({
        model: modelOf({ key }),
        calls: tally.calls,
        volume: tally.volume,
        usd: nanoUsdToDecimalString(tally.nanoUsd),
      })),
    byProject: [...projects.entries()]
      .map(([projectId, tally]) => ({
        projectId,
        name: projectNames.get(projectId) ?? projectId,
        tally,
      }))
      .toSorted(
        (left, right) =>
          compareBigInt({ left: right.tally.nanoUsd, right: left.tally.nanoUsd }) ||
          left.name.localeCompare(right.name),
      )
      .map(({ projectId, name, tally }) => ({
        projectId,
        name,
        calls: tally.calls,
        usd: nanoUsdToDecimalString(tally.nanoUsd),
      })),
  };
}

function modelOf({ key }: { key: string }): string {
  return key.split("\u0000")[0] ?? "";
}

function compareBigInt({ left, right }: { left: bigint; right: bigint }): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
