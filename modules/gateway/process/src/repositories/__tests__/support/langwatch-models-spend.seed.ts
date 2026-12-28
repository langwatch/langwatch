/**
 * The ledger rows the Models Usage read is checked against, folded into any spend record backend:
 * the memory twin in a unit test, a real ClickHouse server in the integration test.
 */
import { Temporal } from "@langwatch/time";

import type { GatewaySpendState } from "../../../eventing/gateway-spend.projection.ts";
import { EMPTY_SPEND_USAGE } from "../../../rules/gateway-spend-projection.rules.ts";
import type { GatewaySpendEventsRepository } from "../../gateway-spend-events.repository.ts";

export const DAY_MS = 86_400_000;
/** 2026-09-14 00:00 UTC, a Monday, well inside any ledger's retention for a test. */
export const FIRST_DAY_MS = Temporal.Instant.from("2026-09-14T00:00:00Z").epochMilliseconds;

export type ModelsSpendSeedIds = Readonly<{
  /** The organization's two projects. */
  projectA: string;
  projectB: string;
  /** A project of another organization. */
  foreignProject: string;
}>;

/** One spend row as the fold writes it, confirmed unless told otherwise. */
function state({
  model,
  requestType,
  status = "confirmed",
  costNanoUsd,
  inputTokens = 0,
  metadata = {},
  occurredAtMs,
  updatedAt = occurredAtMs,
  organizationId,
}: {
  model: string;
  requestType: string;
  status?: GatewaySpendState["status"];
  costNanoUsd: number;
  inputTokens?: number;
  metadata?: Record<string, unknown>;
  occurredAtMs: number;
  updatedAt?: number;
  organizationId: string;
}): GatewaySpendState {
  return {
    status,
    organizationId,
    virtualKeyId: "",
    principalUserId: "",
    endUserId: "",
    model,
    providerKey: "",
    traceId: "",
    requestType,
    labels: [],
    metadataJson: JSON.stringify(metadata),
    podId: "pod-1",
    podSeq: 1,
    usage: { ...EMPTY_SPEND_USAGE, input_tokens: inputTokens },
    rateVersion: "test",
    costNanoUsd,
    errorType: "",
    httpStatus: 0,
    needsReconciliation: false,
    settleReason: "",
    occurredAtMs,
    durationMs: 0,
    createdAt: occurredAtMs,
    updatedAt,
    LastEventOccurredAt: occurredAtMs,
  };
}

/**
 * Counted: a 50-request run and a plain row of Instant, an Evals row, a credit-paid Judge call,
 * a PII row, an unknown model, and a request written twice. Left out: an unconfirmed row, the
 * customer's own model, a row before the window and a row of another organization.
 */
export async function seedModelsSpend({
  spendEvents,
  ids,
  organizationId,
  foreignOrganizationId,
}: {
  spendEvents: GatewaySpendEventsRepository;
  ids: ModelsSpendSeedIds;
  organizationId: string;
  foreignOrganizationId: string;
}): Promise<void> {
  const day0 = FIRST_DAY_MS + 3_600_000;
  const day2 = FIRST_DAY_MS + 2 * DAY_MS + 3_600_000;
  const write = (tenantId: string, requestId: string, at: GatewaySpendState): Promise<void> =>
    spendEvents.upsertFromFold([{ tenantId, gatewayRequestId: requestId, state: at }]);
  const own = { organizationId };

  await write(
    ids.projectA,
    "run-50",
    state({
      ...own,
      model: "langwatch-instant-preview",
      requestType: "instant_eval",
      costNanoUsd: 55_000,
      inputTokens: 1_000_000,
      metadata: { instant_eval: { requests: 50, cost_usd: 0.00001 } },
      occurredAtMs: day0,
    }),
  );
  // The same request confirmed twice, the second time re-priced: only FINAL keeps the latest.
  await write(
    ids.projectA,
    "single",
    state({
      ...own,
      model: "jev",
      requestType: "instant_eval",
      costNanoUsd: 500,
      occurredAtMs: day0,
    }),
  );
  await write(
    ids.projectA,
    "single",
    state({
      ...own,
      model: "jev",
      requestType: "instant_eval",
      costNanoUsd: 1_100,
      inputTokens: 20_000,
      metadata: { instant_eval: { cost_usd: 0.0000009 } },
      occurredAtMs: day0,
      updatedAt: day0 + 1_000,
    }),
  );
  await write(
    ids.projectB,
    "evals",
    state({
      ...own,
      model: "langwatch-judge",
      requestType: "instant_eval",
      costNanoUsd: 130_000,
      inputTokens: 1_000_000,
      metadata: { instant_eval: { requests: 1 } },
      occurredAtMs: day0,
    }),
  );
  await write(
    ids.projectA,
    "api-key-judge",
    state({
      ...own,
      model: "langwatch/judge-preview",
      requestType: "langwatch_models",
      costNanoUsd: 22_100,
      inputTokens: 900,
      occurredAtMs: day0,
    }),
  );
  await write(
    ids.projectB,
    "pii",
    state({
      ...own,
      model: "pii-redaction-model",
      requestType: "pii_redaction",
      costNanoUsd: 48_050,
      metadata: { pii_redaction: { characters: 96_100, texts: 3, cost_usd: 0.00002 } },
      occurredAtMs: day2,
    }),
  );
  await write(
    ids.projectB,
    "mystery",
    state({
      ...own,
      model: "mystery-model",
      requestType: "instant_eval",
      costNanoUsd: 7,
      inputTokens: 5,
      occurredAtMs: day2,
    }),
  );
  await write(
    ids.projectA,
    "unconfirmed",
    state({
      ...own,
      model: "langwatch-instant-preview",
      requestType: "instant_eval",
      status: "failed",
      costNanoUsd: 999_999,
      occurredAtMs: day2,
    }),
  );
  await write(
    ids.projectA,
    "own-model",
    state({
      ...own,
      model: "gpt-5-mini",
      requestType: "instant_eval_decision_model",
      costNanoUsd: 888_888,
      occurredAtMs: day2,
    }),
  );
  await write(
    ids.projectA,
    "before-window",
    state({
      ...own,
      model: "langwatch-instant-preview",
      requestType: "instant_eval",
      costNanoUsd: 777_777,
      occurredAtMs: FIRST_DAY_MS - DAY_MS,
    }),
  );
  await write(
    ids.foreignProject,
    "foreign",
    state({
      organizationId: foreignOrganizationId,
      model: "langwatch-instant-preview",
      requestType: "instant_eval",
      costNanoUsd: 666_666,
      occurredAtMs: day2,
    }),
  );
}

/** What the seed leaves in a window from day 0 to day 3, as groups, in the read's own order. */
export const EXPECTED_SEEDED_GROUPS = (ids: ModelsSpendSeedIds) =>
  [
    ["2026-09-14", "jev", "instant_eval", ids.projectA, 1, 20_000, 0, 1_100n],
    [
      "2026-09-14",
      "langwatch-instant-preview",
      "instant_eval",
      ids.projectA,
      50,
      1_000_000,
      0,
      55_000n,
    ],
    ["2026-09-14", "langwatch-judge", "instant_eval", ids.projectB, 1, 1_000_000, 0, 130_000n],
    ["2026-09-14", "langwatch/judge-preview", "langwatch_models", ids.projectA, 1, 900, 0, 22_100n],
    ["2026-09-16", "mystery-model", "instant_eval", ids.projectB, 1, 5, 0, 7n],
    ["2026-09-16", "pii-redaction-model", "pii_redaction", ids.projectB, 1, 0, 96_100, 48_050n],
  ] as const;
