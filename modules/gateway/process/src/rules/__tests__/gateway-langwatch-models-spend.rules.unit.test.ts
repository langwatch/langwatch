/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { PII_REDACTION_SPEND_MODEL } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  INSTANT_EVAL_JUDGE_ROUTED_SPEND_MODEL,
  INSTANT_EVAL_SCENARIO_JUDGE_SPEND_MODEL,
  INSTANT_EVAL_SPEND_MODEL,
} from "@langwatch/instant-eval-judge-contract";
import {
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_EVALS_MODEL_ID,
  LANGWATCH_HOSTED_MODELS,
  LANGWATCH_JUDGE_MODEL_ID,
  LANGWATCH_PII_MODEL_ID,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import type { LangWatchModelsSpendGroup } from "../../repositories/gateway-langwatch-models-spend.repository.ts";
import {
  callsOfLedgerRow,
  foldLangWatchModelsSpend,
  publicModelOfLedgerName,
} from "../gateway-langwatch-models-spend.rules.ts";

function group(overrides: Partial<LangWatchModelsSpendGroup>): LangWatchModelsSpendGroup {
  return {
    day: "2026-09-14",
    model: "langwatch-instant-preview",
    requestType: "instant_eval",
    projectId: "project-a",
    calls: 1,
    inputTokens: 0,
    characters: 0,
    costNanoUsd: 0n,
    ...overrides,
  };
}

const fold = (groups: LangWatchModelsSpendGroup[]) => {
  const read = foldLangWatchModelsSpend({
    groups,
    coverage: "organization",
    projectNames: new Map([["project-a", "Alpha"]]),
  });
  return read;
};

describe("publicModelOfLedgerName", () => {
  /** @scenario Every ledger name, before and after the rename, is one public model */
  it.each<readonly [string, string]>([
    [INSTANT_EVAL_SPEND_MODEL, LANGWATCH_DECISION_MODEL_ID],
    ["langwatch-instant-preview", LANGWATCH_DECISION_MODEL_ID],
    ["langwatch-evals-preview", LANGWATCH_DECISION_MODEL_ID],
    ["langwatch-judge", LANGWATCH_EVALS_MODEL_ID],
    ["langwatch-judge-preview", LANGWATCH_JUDGE_MODEL_ID],
    ["pii-redaction-model", LANGWATCH_PII_MODEL_ID],
    ["jev", LANGWATCH_DECISION_MODEL_ID],
    [INSTANT_EVAL_JUDGE_ROUTED_SPEND_MODEL, LANGWATCH_EVALS_MODEL_ID],
    [INSTANT_EVAL_SCENARIO_JUDGE_SPEND_MODEL, LANGWATCH_JUDGE_MODEL_ID],
    [PII_REDACTION_SPEND_MODEL, LANGWATCH_PII_MODEL_ID],
    ...LANGWATCH_HOSTED_MODELS.map((model) => [model.id, model.id] as const),
    ["langwatch/instant-evals", LANGWATCH_DECISION_MODEL_ID],
  ])("names ledger model %s as %s", (ledgerName, publicId) => {
    expect(publicModelOfLedgerName(ledgerName)).toBe(publicId);
  });

  /** @scenario A model the map does not know keeps the totals whole */
  it("keeps a name nothing maps, and never reads a name off the object prototype", () => {
    expect(publicModelOfLedgerName("mystery-model")).toBe("mystery-model");
    expect(publicModelOfLedgerName("constructor")).toBe("constructor");
  });

  /** @scenario Every ledger name, before and after the rename, is one public model */
  it("tells the ledger's dash evals-preview from the public slash one", () => {
    expect(publicModelOfLedgerName("langwatch-evals-preview")).toBe("langwatch/instant-preview");
    expect(publicModelOfLedgerName("langwatch/evals-preview")).toBe("langwatch/evals-preview");
  });
});

describe("callsOfLedgerRow", () => {
  /** @scenario A call is a request, not a row */
  it("counts the requests a run made, at least one, and a PII row as one", () => {
    const run = (metadata: string) => callsOfLedgerRow({ requestType: "instant_eval", metadata });

    expect(run('{"instant_eval":{"requests":50}}')).toBe(50);
    expect(run('{"instant_eval":{"requests":0}}')).toBe(1);
    expect(run("{}")).toBe(1);
    expect(run("not json")).toBe(1);
    expect(callsOfLedgerRow({ requestType: "pii_redaction", metadata: "{}" })).toBe(1);
  });
});

describe("foldLangWatchModelsSpend", () => {
  const groups = [
    group({ calls: 50, inputTokens: 1_000_000, costNanoUsd: 55_000n }),
    group({ model: "jev", day: "2026-09-15", calls: 1, inputTokens: 20_000, costNanoUsd: 1_100n }),
    group({
      model: PII_REDACTION_SPEND_MODEL,
      requestType: "pii_redaction",
      projectId: "project-b",
      characters: 96_100,
      costNanoUsd: 48_050n,
    }),
    group({ model: "mystery-model", projectId: "project-b", inputTokens: 5, costNanoUsd: 7n }),
  ];

  /** @scenario The total equals the sum billing makes over the same rows */
  it("makes the total, the bars and both tables add up to one nano-USD figure", () => {
    const read = fold(groups);
    const sumUsd = (rows: { usd: string }[]) =>
      rows.reduce((sum, row) => sum + BigInt(Math.round(Number(row.usd) * 1e9)), 0n);

    expect(read.totalUsd).toBe("0.000104157");
    expect(sumUsd(read.byDay)).toBe(104_157n);
    expect(sumUsd(read.byModel)).toBe(104_157n);
    expect(sumUsd(read.byProject)).toBe(104_157n);
    expect(read.byModel.reduce((sum, row) => sum + row.calls, 0)).toBe(read.totalCalls);
  });

  /** @scenario Every ledger name, before and after the rename, is one public model */
  it("merges old and new ledger names into one public model, in catalogue order", () => {
    const read = fold(groups);

    expect(read.byModel.map((row) => row.model)).toEqual([
      "langwatch/instant-preview",
      "langwatch/pii-redaction-1",
      "mystery-model",
    ]);
    expect(read.byModel[0]).toMatchObject({ calls: 51, usd: "0.0000561" });
  });

  /** @scenario A PII row is one call and its volume is characters */
  it("gives PII a volume in characters and the others one in input tokens", () => {
    const read = fold(groups);

    expect(read.byModel.find((row) => row.model === "langwatch/pii-redaction-1")).toMatchObject({
      calls: 1,
      volume: { unit: "characters", amount: 96_100 },
    });
    expect(read.byModel[0]?.volume).toEqual({ unit: "input_tokens", amount: 1_020_000 });
  });

  /** @scenario A model the map does not know keeps the totals whole */
  it("keeps an unknown model as its own row so the rows add up", () => {
    const read = fold(groups);

    expect(read.byModel.some((row) => row.model === "mystery-model")).toBe(true);
    expect(read.byProject.map((row) => [row.name, row.calls])).toEqual([
      ["Alpha", 51],
      ["project-b", 2],
    ]);
  });

  /** @scenario Our own cost never reaches the answer */
  it("carries no field named for our own cost", () => {
    const read = fold(groups);

    expect(JSON.stringify(read)).not.toMatch(/cost/i);
  });

  /** @scenario An organization without projects reads empty */
  it("reads empty when nothing was recorded", () => {
    expect(fold([])).toEqual({
      coverage: "organization",
      totalUsd: "0",
      totalCalls: 0,
      byDay: [],
      byModel: [],
      byProject: [],
    });
  });
});
