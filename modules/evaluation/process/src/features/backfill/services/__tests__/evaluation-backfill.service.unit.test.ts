/** @see modules/evaluation/specs/online-evaluation-backfill.feature */
import { dataPrivacyOverMemory } from "@langwatch/data-privacy-process/testing";
import { describe, expect, it } from "vitest";

import {
  isBackfillSampled,
  backfillEligibilityOf,
} from "../../../../rules/evaluation-backfill.rules.ts";
import {
  backfillHarness,
  bucketOf,
  conversationMonitor,
  DAY_MS,
  indexOf,
  MEMBER,
  MINUTE_MS,
  MONITOR,
  NOW,
  piiMonitor,
  PROJECT,
  queryEngineMonitor,
  storedTraces,
  traceMonitor,
} from "./evaluation-backfill.fixtures.ts";

const WEEK_AGO = NOW - 7 * DAY_MS;
const state = { projectId: PROJECT, monitorId: MONITOR };

describe("which evaluations and dates a backfill takes", () => {
  /** @scenario "Trace-level and conversation-level evaluations with a query can be backfilled" */
  it("takes a trace-level and a conversation-level evaluation with a query", async () => {
    for (const monitor of [traceMonitor(), conversationMonitor()]) {
      const { service } = backfillHarness({ monitor });
      expect(await service.getState(state, MEMBER)).toEqual({ backfill: null, refusal: null });
    }
  });

  /** @scenario "An evaluation the backfill cannot count is refused with its reason" */
  it.each([
    ["off", traceMonitor({ enabled: false })],
    ["batch_level", traceMonitor({ level: "batch" })],
    ["no_query", traceMonitor({ query: null, matchPlan: null })],
    [
      "runs_after_another",
      traceMonitor({ matchPlan: { ...traceMonitor().matchPlan, runsAfter: ["monitor-a"] } }),
    ],
  ] as const)("refuses one that is %s, and refuses starting it", async (refusal, monitor) => {
    const harness = backfillHarness({ monitor });

    expect(await harness.service.getState(state, MEMBER)).toEqual({ backfill: null, refusal });
    await expect(harness.start(WEEK_AGO)).rejects.toMatchObject({
      code: "online_evaluation_backfill_refused",
      meta: { refusal },
    });
  });

  /** @scenario "PII detection is backfilled only once its price is accepted" */
  it("refuses PII detection whose price no admin accepted, and refuses starting it", async () => {
    const harness = backfillHarness({
      monitor: piiMonitor(),
      traces: storedTraces({ count: 3 }),
      piiTerms: { kind: "not_accepted" },
    });
    const refusal = "pii_price_not_accepted";

    expect(await harness.service.getState(state, MEMBER)).toEqual({ backfill: null, refusal });
    const refused = { code: "online_evaluation_backfill_refused", meta: { refusal } };
    await expect(harness.preview(WEEK_AGO)).rejects.toMatchObject(refused);
    await expect(harness.start(WEEK_AGO)).rejects.toMatchObject(refused);
  });

  /** @scenario "PII detection is backfilled only once its price is accepted" */
  it.each([
    { kind: "charged", by: "checks_price", since: 0 },
    { kind: "kept_free" },
    { kind: "licensed" },
  ] as const)("backfills PII detection on terms that are $kind", async (piiTerms) => {
    const harness = backfillHarness({
      monitor: piiMonitor(),
      traces: storedTraces({ count: 3 }),
      piiTerms,
    });

    expect((await harness.preview(WEEK_AGO)).toJudge.count).toBe(3);
  });

  /** @scenario "PII detection is backfilled where staff set who pays for its checks" */
  it.each(["kept_free", "charged"] as const)(
    "backfills PII detection whose checks staff set to %s up to an amount a month",
    async (kind) => {
      const { app } = await dataPrivacyOverMemory({ flags: ["release_pii_checks_need_payer"] });
      const input = { monitor: piiMonitor(), traces: storedTraces({ count: 3 }) };
      const harness = backfillHarness({
        ...input,
        privacy: { getPiiCheckTerms: () => app.getPiiCheckTerms({ projectId: "project-1" }) },
      });
      const refusal = "pii_price_not_accepted";
      await expect(harness.start(WEEK_AGO)).rejects.toMatchObject({ meta: { refusal } });

      await app.setPiiCheckTerms({
        organizationId: "organization-1",
        kind,
        monthlyMaximumUsd: 5,
      });

      expect((await harness.preview(WEEK_AGO)).toJudge.count).toBe(3);
      expect(await harness.start(WEEK_AGO)).toMatchObject({ status: "running" });
    },
  );

  /** @scenario "A backfill starts at the oldest trace the project still keeps" */
  it("starts at the oldest day the project keeps", async () => {
    const { preview } = backfillHarness({ retentionDays: 30 });

    expect((await preview(NOW - 60 * DAY_MS)).from).toBe(NOW - 30 * DAY_MS);
  });

  /** @scenario "A backfill leaves the traces of the last minutes to the live evaluation" */
  it("ends 10 minutes ago, or a conversation's quiet time ago", async () => {
    const byTrace = await backfillHarness().preview(WEEK_AGO);
    const byConversation = await backfillHarness({ monitor: conversationMonitor() }).preview(
      WEEK_AGO,
    );

    expect(byTrace.to).toBe(NOW - 10 * MINUTE_MS);
    expect(byConversation.to).toBe(NOW - 30 * MINUTE_MS);
    expect(byConversation.unit).toBe("conversation");
  });

  /** @scenario "Without the flag no backfill is previewed, started or run" */
  it("refuses a preview and a start with the flag off, and stops a running one", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 3 }) });
    await harness.start(WEEK_AGO);
    harness.state.flag = false;

    const refused = { code: "online_evaluations_editor_not_enabled" };
    await expect(harness.preview(WEEK_AGO)).rejects.toMatchObject(refused);
    await expect(harness.start(WEEK_AGO)).rejects.toMatchObject(refused);
    await harness.run();
    expect(await harness.read()).toMatchObject({ status: "stopped", stopReason: "not_enabled" });
    expect(harness.sent).toEqual([]);
  });
});

describe("a backfill's preview", () => {
  /** @scenario "The preview counts exactly when few traces are in the range" */
  it("checks every trace when they are few", async () => {
    const { preview } = backfillHarness({
      traces: storedTraces({ count: 1_200 }),
      matches: (traceId) => indexOf(traceId) < 300,
      judged: Array.from({ length: 40 }, (_, index) => ({
        traceId: `trace-${index}`,
        atVersion: true,
        atOtherVersion: false,
      })),
    });

    expect(await preview(WEEK_AGO)).toMatchObject({
      storedTraces: 1_200,
      toJudge: { count: 260, precision: "exact" },
      alreadyJudged: 40,
      isOverLimit: false,
    });
  });

  /** @scenario "The preview counts from a sample when many traces are in the range" */
  it("scales a sample when they are many", async () => {
    const { preview } = backfillHarness({
      traces: storedTraces({ count: 120_000 }),
      // The sample takes every 60th trace, so this holds on a quarter of the sample too.
      matches: (traceId) => Math.floor(indexOf(traceId) / 60) % 4 === 0,
    });

    expect((await preview(WEEK_AGO)).toJudge).toEqual({ count: 30_000, precision: "about" });
  });

  /** @scenario "A sample with few matches gives an upper bound, not an estimate" */
  it("gives an upper bound when the sample finds none", async () => {
    const { preview } = backfillHarness({
      traces: storedTraces({ count: 120_000 }),
      matches: () => false,
    });

    expect(await preview(WEEK_AGO)).toMatchObject({
      storedTraces: 120_000,
      toJudge: { count: 200, precision: "fewer_than" },
      alreadyJudged: 0,
    });
  });

  /** @scenario "The preview counts past a million stored traces" */
  it("counts the older traces when the newest million are judged", async () => {
    const { preview } = backfillHarness({
      traces: storedTraces({ count: 1_200_000, everyMs: 100 }),
      judged: Array.from({ length: 1_000_000 }, (_, index) => ({
        traceId: `trace-${index}`,
        atVersion: true,
        atOtherVersion: false,
      })),
    });

    expect(await preview(WEEK_AGO)).toMatchObject({
      storedTraces: 1_200_000,
      toJudge: { count: 100_000, precision: "about" },
      isOverLimit: true,
    });
  }, 60_000);

  /** @scenario "Traces a guardrail blocked before an answer are not judged" */
  it("leaves out blocked traces without an output, but not their conversation", async () => {
    const traces = storedTraces({ count: 4, conversationId: "thread-1" }).map((trace, index) => ({
      ...trace,
      isBlockedWithoutOutput: index < 2,
    }));
    const byTrace = backfillHarness({ traces });
    const byConversation = backfillHarness({ monitor: conversationMonitor(), traces });

    expect((await byTrace.preview(WEEK_AGO)).toJudge.count).toBe(2);
    await byTrace.start(WEEK_AGO);
    await byTrace.run();
    expect(byTrace.sent.map((item) => item.traceId)).toEqual(["trace-2", "trace-3"]);
    expect((await byConversation.preview(WEEK_AGO)).toJudge.count).toBe(1);
  });

  /** @scenario "A preview draws on its own limit and says so in its own words" */
  it("answers while the job's window is used up, and is refused past its own", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 3 }) });
    harness.state.spentBudgets = ["backfill"];
    expect((await harness.preview(WEEK_AGO)).toJudge.count).toBe(3);

    harness.state.spentBudgets = ["backfill_preview"];
    await expect(harness.preview(WEEK_AGO)).rejects.toMatchObject({
      code: "online_evaluation_backfill_preview_busy",
      retryable: true,
    });
  });

  /** @scenario "The preview prices the traces at what the evaluation cost per judged trace" */
  it("prices each trace at the version's recent average", async () => {
    const { preview } = backfillHarness({
      traces: storedTraces({ count: 1_000 }),
      buckets: [
        bucketOf({ priced: 100, costUsd: 0.2 }),
        bucketOf({ version: 2, priced: 100, costUsd: 9 }),
      ],
    });

    const priced = await preview(WEEK_AGO);
    expect(priced.costPerCallUsd).toBeCloseTo(0.002);
    expect(priced.estimatedCostUsd).toBeCloseTo(2);
  });

  /** @scenario "The preview has no price for a judge with no recorded and no known cost" */
  it("has no price when none is recorded or known, and still asks for an amount", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 10 }) });

    expect(await harness.preview(WEEK_AGO)).toMatchObject({
      paysJudge: true,
      costPerCallUsd: null,
      estimatedCostUsd: null,
    });
    await expect(harness.start(WEEK_AGO, null)).rejects.toMatchObject({
      code: "online_evaluation_backfill_amount_required",
    });
  });

  /** @scenario "The preview says when most traces have a good result from an earlier version" */
  it("says when most of them are judged again", async () => {
    const judgedBefore = (count: number) =>
      backfillHarness({
        traces: storedTraces({ count: 10 }),
        judged: Array.from({ length: count }, (_, index) => ({
          traceId: `trace-${index}`,
          atVersion: false,
          atOtherVersion: true,
        })),
      }).preview(WEEK_AGO);

    expect(await judgedBefore(6)).toMatchObject({
      toJudge: { count: 10 },
      mostlyJudgedByAnotherVersion: true,
    });
    expect((await judgedBefore(5)).mostlyJudgedByAnotherVersion).toBe(false);
  });

  /** @scenario "A trace the evaluation's sample rate leaves out is not counted" */
  it("counts only what the sample rate keeps", async () => {
    const monitor = traceMonitor({ sample: 0.1 });
    const traces = storedTraces({ count: 1_000 });
    const eligibility = backfillEligibilityOf(monitor);
    if (eligibility.kind !== "eligible") throw new Error("the evaluation is eligible");
    const { target } = eligibility;
    const kept = traces.filter((trace) => isBackfillSampled({ target, trace })).length;

    const { toJudge } = await backfillHarness({ monitor, traces }).preview(WEEK_AGO);

    expect(kept).toBeGreaterThan(50);
    expect(kept).toBeLessThan(150);
    expect(toJudge.count).toBe(kept);
  });
});

describe("the preview of an evaluation that keeps its own conditions", () => {
  // As a save stores it: the conditions, and the mark that keeps the old path from judging.
  const keeping = (condition: Record<string, unknown>) => ({
    preconditions: [condition, { field: "traces.error", rule: "is", value: "query_only" }],
    preconditionsAfterQuery: true,
  });
  const KEPT = keeping({ field: "input", rule: "contains", value: "order" });
  const everyNth = (nth: number) => (traceId: string) =>
    indexOf(traceId) % nth === 0 ? "my order" : "hello";

  /** @scenario "The preview counts and prices only traces that meet the evaluation's own conditions" */
  it("counts and prices only the matches that meet them", async () => {
    const stored = {
      traces: storedTraces({ count: 100 }),
      inputOf: everyNth(4),
      buckets: [bucketOf({ priced: 100, costUsd: 0.2 })],
    };
    const kept = await backfillHarness({ ...stored, monitor: traceMonitor(KEPT) }).preview(
      WEEK_AGO,
    );
    const queryAlone = await backfillHarness({
      ...stored,
      monitor: traceMonitor({ ...KEPT, preconditionsAfterQuery: false }),
    }).preview(WEEK_AGO);

    expect(kept.toJudge).toEqual({ count: 25, precision: "exact" });
    expect(kept.estimatedCostUsd).toBeCloseTo(0.05);
    expect(queryAlone.toJudge).toEqual({ count: 100, precision: "exact" });
  });

  /** @scenario "Only traces that meet the conditions count as judged again" */
  it("compares the traces that meet them with the results of those same traces", async () => {
    const judgedBefore = (isJudged: (index: number) => boolean) =>
      backfillHarness({
        monitor: traceMonitor(KEPT),
        traces: storedTraces({ count: 100 }),
        inputOf: everyNth(4),
        judged: Array.from({ length: 100 }, (_, index) => index)
          .filter(isJudged)
          .map((index) => ({
            traceId: `trace-${index}`,
            atVersion: false,
            atOtherVersion: true,
          })),
      }).preview(WEEK_AGO);

    expect(await judgedBefore((index) => index % 4 !== 0)).toMatchObject({
      toJudge: { count: 25 },
      mostlyJudgedByAnotherVersion: false,
    });
    expect(await judgedBefore((index) => index % 4 === 0)).toMatchObject({
      toJudge: { count: 25 },
      mostlyJudgedByAnotherVersion: true,
    });
  });

  /** @scenario "The conditions are checked on a share of many matches and scaled" */
  it("checks an even share of many matches and scales it", async () => {
    const harness = backfillHarness({
      monitor: traceMonitor(KEPT),
      traces: storedTraces({ count: 1_000 }),
      inputOf: (traceId) => (indexOf(traceId) % 10 === 0 ? "my order" : "hello"),
    });

    const { toJudge } = await harness.preview(WEEK_AGO);

    expect(harness.conditionReads).toHaveLength(200);
    expect(harness.conditionReads.map(indexOf).slice(0, 3)).toEqual([0, 5, 10]);
    expect(harness.conditionReadTimes.slice(0, 2)).toEqual(
      [0, 5].map((index) => storedTraces({ count: 6 })[index]?.occurredAt),
    );
    expect(indexOf(harness.conditionReads.at(-1) ?? "")).toBe(995);
    expect(toJudge).toEqual({ count: 500, precision: "about" });
  });

  /** @scenario "A backfill judges the traces its preview counted" */
  it.each([
    {
      condition: { field: "traces.origin", rule: "is", value: "application" },
      attribute: "langwatch.origin",
      met: "application",
      other: "simulation",
    },
    {
      condition: { field: "metadata.labels", rule: "contains", value: "billing" },
      attribute: "langwatch.labels",
      met: '["billing"]',
      other: '["search"]',
    },
  ])("judges what the preview counts on $condition.field", async (example) => {
    const { condition, attribute, met, other } = example;
    const harness = backfillHarness({
      monitor: traceMonitor(keeping(condition)),
      traces: storedTraces({ count: 8 }),
      attributesOf: (traceId) => ({ [attribute]: indexOf(traceId) % 4 === 0 ? met : other }),
    });

    const { toJudge } = await harness.preview(WEEK_AGO);
    await harness.start(WEEK_AGO);
    await harness.run();

    expect(toJudge).toEqual({ count: 2, precision: "exact" });
    expect(harness.sent).toHaveLength(8);
    expect(await harness.judged()).toEqual(["trace-0", "trace-4"]);
  });

  /** @scenario "The preview is refused when a kept condition reads a restricted attribute" */
  it("refuses the member a rule holds back, before a trace is checked", async () => {
    const monitor = traceMonitor(
      keeping({ field: "metadata.user_id", rule: "is", value: "user-1" }),
    );
    const previewUnder = async (viewerRules: Parameters<typeof backfillHarness>[0]) => {
      const harness = backfillHarness({
        monitor,
        traces: storedTraces({ count: 4 }),
        attributesOf: () => ({ "langwatch.user_id": "user-1" }),
        ...viewerRules,
      });
      const preview = await harness.preview(WEEK_AGO).catch((error: unknown) => ({ error }));
      return { preview, reads: harness.conditionReads.length };
    };
    const hiding = (pattern: string) => ({ hiddenAttributes: [{ pattern, visibleTo: "Admins" }] });

    expect(await previewUnder({ viewerRules: hiding("langwatch.user_id") })).toMatchObject({
      preview: { error: { code: "trace_attribute_values_withheld", httpStatus: 403 } },
      reads: 0,
    });
    expect(
      await previewUnder({ viewerRules: { ...hiding("*"), policyUnresolved: true } }),
    ).toMatchObject({
      preview: { error: { code: "data_privacy_rules_unavailable", httpStatus: 503 } },
      reads: 0,
    });
    expect(await previewUnder({ viewerRules: hiding("acme.*") })).toMatchObject({
      preview: { toJudge: { count: 4, precision: "exact" } },
      reads: 4,
    });
  });

  /** @scenario "The preview of an evaluation with only its query counts every match" */
  it("counts every match when the mark is the only stored condition", async () => {
    const { preconditions } = KEPT;
    const harness = backfillHarness({
      monitor: traceMonitor({ ...KEPT, preconditions: preconditions.slice(1) }),
      traces: storedTraces({ count: 10 }),
    });

    expect((await harness.preview(WEEK_AGO)).toJudge).toEqual({ count: 10, precision: "exact" });
    expect(harness.conditionReads).toEqual([]);
  });

  /** @scenario "The preview counts nothing for conditions stored in a shape no run reads" */
  it("counts none when the stored conditions are not a list", async () => {
    const harness = backfillHarness({
      monitor: traceMonitor({ ...KEPT, preconditions: {} }),
      traces: storedTraces({ count: 10 }),
    });

    expect((await harness.preview(WEEK_AGO)).toJudge).toEqual({ count: 0, precision: "exact" });
  });
});

describe("starting and stopping a backfill", () => {
  /** @scenario "One backfill runs per evaluation at a time" */
  it("refuses a second one while the first runs", async () => {
    const harness = backfillHarness();
    const first = await harness.start(WEEK_AGO);

    await expect(harness.start(WEEK_AGO)).rejects.toMatchObject({
      code: "online_evaluation_backfill_running",
    });
    expect(await harness.read()).toMatchObject({ id: first.id, status: "running" });
  });

  /** @scenario "A backfill that pays a judge needs an amount to stop at" */
  it("asks for an amount only when judging costs", async () => {
    await expect(backfillHarness().start(WEEK_AGO, null)).rejects.toMatchObject({
      code: "online_evaluation_backfill_amount_required",
    });

    const free = backfillHarness({ monitor: queryEngineMonitor() });
    expect(await free.preview(WEEK_AGO)).toMatchObject({ paysJudge: false, estimatedCostUsd: 0 });
    expect(await free.start(WEEK_AGO, null)).toMatchObject({ status: "running", limitUsd: null });
  });

  /** @scenario "A backfill is not started once its evaluation changed since the preview" */
  it.each([
    ["was edited", traceMonitor({ updatedAt: new Date(NOW) })],
    ["got a new evaluator version", traceMonitor({ evaluator: { version: 4, config: {} } })],
  ])("refuses a start when the evaluation %s since the preview", async (_, monitor) => {
    const harness = backfillHarness({ traces: storedTraces({ count: 3 }) });
    const { revision } = await harness.preview(WEEK_AGO);
    harness.state.monitor = monitor;
    const confirmed = { ...state, from: WEEK_AGO, expected: 3, revision, limitUsd: 5 };

    await expect(harness.service.start(confirmed, MEMBER)).rejects.toMatchObject({
      code: "online_evaluation_backfill_changed",
    });
    expect((await harness.service.getState(state, MEMBER)).backfill).toBeNull();
  });

  it("answers a stop of one that ended as it ended", async () => {
    const harness = backfillHarness();
    const { id } = await harness.start(WEEK_AGO);
    await harness.backfills.end({
      projectId: PROJECT,
      id,
      status: "stopped",
      reason: "amount",
      nowMs: NOW,
    });

    expect(await harness.service.stop({ ...state, backfillId: id }, MEMBER)).toMatchObject({
      stopReason: "amount",
    });
    await expect(
      harness.service.stop({ projectId: PROJECT, monitorId: "other", backfillId: id }, MEMBER),
    ).rejects.toMatchObject({ code: "online_evaluation_backfill_not_found" });
  });

  /** @scenario "The spend of a backfill is hidden from a member who cannot see costs" */
  it("shows the counts without the amounts to a member who cannot see costs", async () => {
    const harness = backfillHarness({ canSeeCosts: false });
    await harness.start(WEEK_AGO);

    const { backfill } = await harness.service.getState(state, MEMBER);

    expect(backfill).toMatchObject({ sent: 0, judged: 0, spentUsd: null, limitUsd: null });
  });
});
