/**
 * @vitest-environment node
 * @see modules/gateway/specs/gateway-realtime-session-metering.feature
 * Usage reports and the settlement sweep over the memory session repository.
 */
import type {
  GatewayBudgetCheckInput,
  GatewayBudgetCheckResult,
  GatewayBudgetResolutionTarget,
  GatewayBudgetResource,
  GatewayResolvedBudget,
  SpendUsage,
} from "@langwatch/gateway-contract";
import { isUnpricedRateVersion } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant, type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import { MemoryElevenLabsConversationChannel } from "../../channels/memory/memory.elevenlabs-conversation.channel.ts";
import type { ConfirmSpendCommandData } from "../../eventing/gateway-spend-commands.process.ts";
import { GatewayRealtimeSessionMeteringService } from "../../features/realtime-session/services/gateway-realtime-session-metering.service.ts";
import {
  GatewayRealtimeSessionReconciliationService,
  realtimeSessionReconciliationConfig,
} from "../../features/realtime-session/services/gateway-realtime-session-reconciliation.service.ts";
import { GatewayRealtimeSessionSweepService } from "../../features/realtime-session/services/gateway-realtime-session-sweep.service.ts";
import {
  GatewayRealtimeSessionService,
  REALTIME_OPEN_SESSION_WINDOW_MS,
  type GatewayRealtimeSessionCollaborators,
  type GatewaySpendConfirmation,
  type ReserveInput,
} from "../../features/realtime-session/services/gateway-realtime-session.service.ts";
import type { GatewaySpanIngestion } from "../../features/realtime-session/services/gateway-realtime-settlement-span.service.ts";
import { GatewayErasedSpendService } from "../../features/spend/services/gateway-erased-spend.service.ts";
import { ModelCatalogGatewaySpendRatingService } from "../../features/spend/services/model-catalog-gateway-spend-rating.service.ts";
import { MemoryGatewayRealtimeSessionRepository } from "../../repositories/memory/memory.gateway-realtime-session.repository.ts";
import { REALTIME_EXPIRY_CLOSE_REASON } from "../../rules/gateway-realtime-unreported-session.rules.ts";
import { EMPTY_SPEND_USAGE } from "../../rules/gateway-spend-projection.rules.ts";
import { GatewayElevenLabsCredentialService } from "../gateway-elevenlabs-credential.service.ts";

const PROJECT_ID = "project-1";
const ORG_ID = "organization-1";
const KEY_ID = "key-1";
const SESSION_ID = "session-1";
const MODEL = "openai/gpt-realtime-1.5";
const TRANSCRIPTION_MODEL = "elevenlabs/scribe_v1";
const END_USER_ID = "end-user-1";

const rating = ModelCatalogGatewaySpendRatingService.create();
const operations = GatewayRealtimeSessionService.create();
const metering = GatewayRealtimeSessionMeteringService.create();

function costOf(usage: Partial<SpendUsage>, model = MODEL): number {
  return rating.rate({ model, usage: { ...EMPTY_SPEND_USAGE, ...usage } }).costNanoUsd;
}

class RecordingSpendConfirmation implements GatewaySpendConfirmation {
  readonly sent: ConfirmSpendCommandData[] = [];

  async confirmSpend(data: ConfirmSpendCommandData): Promise<void> {
    this.sent.push(data);
  }
}

class RecordingSpanIngestion implements GatewaySpanIngestion {
  readonly spans: Parameters<GatewaySpanIngestion["ingestNormalizedSpan"]>[0][] = [];

  async ingestNormalizedSpan(
    input: Parameters<GatewaySpanIngestion["ingestNormalizedSpan"]>[0],
  ): Promise<void> {
    this.spans.push(input);
  }
}

/** One blocking key budget whose ledger holds `ledgerNanoUsd`; blocks at the limit. */
class LedgerBudgetCheck {
  readonly asked: GatewayBudgetCheckInput[] = [];

  constructor(
    private readonly budget: { limitNanoUsd: number; ledgerNanoUsd: number; scope?: string },
  ) {}

  async checkBudget(input: GatewayBudgetCheckInput): Promise<GatewayBudgetCheckResult> {
    this.asked.push(input);
    const projectedNanoUsd = Math.round(Number(input.projectedCostUsd) * 1_000_000_000);
    const blocked = this.budget.ledgerNanoUsd + projectedNanoUsd >= this.budget.limitNanoUsd;
    const line = {
      budgetId: "budget-key",
      scope: this.budget.scope ?? "virtual_key",
      scopeId: KEY_ID,
      window: "month",
      limitUsd: "5",
      spentUsd: "0",
    };

    return {
      decision: blocked ? "hard_block" : "allow",
      warnings: [],
      blockReason: blocked ? "Budget exceeded" : null,
      blockedBy: blocked ? [line] : [],
      scopes: [],
    };
  }
}

/** The budgets a reservation is held to; blocking unless a test says otherwise. */
class ReservationBudgets extends LedgerBudgetCheck {
  readonly resolved: GatewayBudgetResolutionTarget[] = [];

  constructor(private readonly applicable: Partial<GatewayBudgetResource>[]) {
    super({ limitNanoUsd: 5_000_000_000, ledgerNanoUsd: 0 });
  }

  async resolveApplicableBudgets(
    input: GatewayBudgetResolutionTarget,
  ): Promise<GatewayResolvedBudget[]> {
    this.resolved.push(input);
    const epoch = nowInstant().subtract({ hours: 24 * 90 });

    return this.applicable.map((fields) => ({
      budget: {
        id: "budget-key",
        scopeType: "VIRTUAL_KEY",
        window: "TOTAL",
        onBreach: "BLOCK",
        providerKey: null,
        timezone: null,
        cycleAnchorAt: null,
        lastResetAt: null,
        createdAt: epoch,
        currentPeriodStartedAt: epoch,
        resetsAt: epoch,
        ...fields,
      } as GatewayBudgetResource,
      bucketScopeId: KEY_ID,
      principalUserId: null,
      groupId: null,
      endUserId: null,
    }));
  }
}

class FailingBudgetCheck {
  async checkBudget(): Promise<GatewayBudgetCheckResult> {
    throw new Error("the budget store is unreachable");
  }
}

function attr(span: RecordingSpanIngestion["spans"][number], key: string): unknown {
  const attributes = span.span.attributes as {
    key: string;
    value: { doubleValue?: number; stringValue?: string };
  }[];
  const found = attributes.find((attribute) => attribute.key === key);

  return found?.value.doubleValue ?? found?.value.stringValue;
}

async function openSession(options?: {
  session?: Partial<ReserveInput>;
  budgets?: GatewayRealtimeSessionCollaborators["budgets"];
  maxOpenSessions?: Record<string, number>;
}) {
  const sessions = MemoryGatewayRealtimeSessionRepository.create({
    maxOpenSessions: options?.maxOpenSessions ?? {},
  });
  const spend = new RecordingSpendConfirmation();
  const spans = new RecordingSpanIngestion();
  const collaborators: GatewayRealtimeSessionCollaborators = {
    sessions,
    spendRating: rating,
    spendConfirmation: spend,
    erasedSpend: GatewayErasedSpendService.create({ traces: new ErasedTraces().api }),
    spanIngestion: spans,
    attribution: {
      findSessionAttribution: async () => ({ principalUserId: "user-1", teamId: "team-1" }),
    },
    budgets: options?.budgets,
  };
  const reserve = (sessionId: string, session?: Partial<ReserveInput>) =>
    operations.reserveRealtimeSession({
      sessionId,
      projectId: PROJECT_ID,
      organizationId: ORG_ID,
      virtualKeyId: KEY_ID,
      modelProviderId: "provider-1",
      vendor: "openai",
      model: MODEL,
      traceId: "trace-1",
      kind: "realtime",
      metering: "client",
      ...options?.session,
      ...session,
      collaborators,
    });
  await reserve(SESSION_ID);
  const report = (input: {
    usage?: Partial<SpendUsage>;
    reportKey?: string;
    model?: string;
    pricedAs?: "transcription";
    final?: boolean;
    durationMs?: number;
    now?: Instant;
  }) =>
    metering.reportRealtimeSessionUsage({
      sessionId: SESSION_ID,
      projectId: PROJECT_ID,
      virtualKeyId: KEY_ID,
      ...input,
      collaborators,
    });
  const reconciler = GatewayRealtimeSessionReconciliationService.create({
    repository: GatewayRealtimeSessionSweepService.create(collaborators),
    credentials: GatewayElevenLabsCredentialService.create({
      modelProviders: createApiFixture<ModelProviderApi>({}),
    }),
    conversations: MemoryElevenLabsConversationChannel.create(),
    logger: { warn: () => void 0, info: () => void 0, error: () => void 0 },
    config: realtimeSessionReconciliationConfig,
    clock: { now: () => nowInstant() },
  });
  const row = (sessionId = SESSION_ID) => {
    const found = sessions.rows.get(sessionId);
    if (!found) throw new Error(`no session ${sessionId}`);
    return found;
  };
  /** Moves a session's mint into the past, as a row that has been open that long. */
  const age = (milliseconds: number, sessionId = SESSION_ID) => {
    const current = row(sessionId);
    sessions.rows.set(sessionId, {
      ...current,
      mintedAt: current.mintedAt.subtract({ milliseconds }),
    });
  };

  return { sessions, spend, spans, collaborators, reserve, report, reconciler, row, age };
}

const PAST_WINDOW_MS = REALTIME_OPEN_SESSION_WINDOW_MS + 60_000;

describe("a usage report of a realtime session", () => {
  describe("when it names the response it belongs to", () => {
    /** @scenario "A keyed report is confirmed as its own spend record and leaves the session open" */
    it("confirms one spend record with the session's attribution and stays open", async () => {
      const { spend, report, row } = await openSession();
      const usage = { input_audio_tokens: 100, output_audio_tokens: 50 };

      const receipt = await report({ reportKey: "resp_1", usage });

      expect(receipt).toMatchObject({
        status: "recorded",
        costNanoUsd: costOf(usage),
        sessionCostNanoUsd: costOf(usage),
      });
      expect(spend.sent).toHaveLength(1);
      expect(spend.sent[0]).toMatchObject({
        gateway_request_id: `${SESSION_ID}.resp_1`,
        request_type: "realtime_response",
        tenantId: PROJECT_ID,
        organization_id: ORG_ID,
        virtual_key_id: KEY_ID,
        principal_user_id: "user-1",
        team_id: "team-1",
        trace_id: "trace-1",
        model: MODEL,
        cost_nano_usd: costOf(usage),
      });
      expect(row().status).toBe("OPEN");
      expect(row().reportCount).toBe(1);
      expect(row().reportedCostNanoUsd).toBe(costOf(usage));
    });
  });

  describe("when the same report is delivered again", () => {
    /** @scenario "Two reports with the same response id count once" */
    it("confirms nothing more and answers duplicate", async () => {
      const { spend, report, row } = await openSession();
      const usage = { input_audio_tokens: 100 };
      await report({ reportKey: "resp_1", usage });

      const again = await report({ reportKey: "resp_1", usage: { input_audio_tokens: 999 } });

      expect(again).toMatchObject({
        status: "duplicate",
        costNanoUsd: 0,
        sessionCostNanoUsd: costOf(usage),
      });
      expect(spend.sent).toHaveLength(1);
      expect(row().reportCount).toBe(1);
      expect(row().reportedCostNanoUsd).toBe(costOf(usage));
    });
  });

  describe("when the session has already closed", () => {
    /** @scenario "A report after the session closed records nothing" */
    it("confirms nothing and answers already closed", async () => {
      const { spend, report, sessions } = await openSession();
      await report({ usage: { input_tokens: 5 } });
      const confirmedAtClose = spend.sent.length;

      const late = await report({ reportKey: "resp_late", usage: { input_audio_tokens: 500 } });

      expect(late).toMatchObject({ status: "already_closed", costNanoUsd: 0 });
      expect(spend.sent).toHaveLength(confirmedAtClose);
      expect(sessions.reports).toHaveLength(0);
    });
  });

  describe("when it is priced as transcription", () => {
    /** @scenario "A transcription report is priced under the session's transcription model" */
    it("rates under the transcription model, and under a model the report names itself", async () => {
      const { spend, report } = await openSession({
        session: { transcriptionModel: TRANSCRIPTION_MODEL },
      });

      const transcribed = await report({
        reportKey: "item_1",
        pricedAs: "transcription",
        usage: { audio_ms: 60_000 },
      });
      await report({
        reportKey: "resp_2",
        model: "openai/gpt-realtime-2.1",
        usage: { output_tokens: 5 },
      });

      expect(transcribed).toMatchObject({
        costNanoUsd: costOf({ audio_ms: 60_000 }, TRANSCRIPTION_MODEL),
      });
      expect(spend.sent.map((sent) => sent.model)).toEqual([
        TRANSCRIPTION_MODEL,
        "openai/gpt-realtime-2.1",
      ]);
    });

    /** @scenario "Transcription usage with no model named has no known cost" */
    it.each([{ audio_ms: 1000 }, { input_tokens: 40, output_tokens: 12 }])(
      "keeps %j and prices nothing when no transcription model is named",
      async (usage) => {
        const { spend, report } = await openSession();

        const receipt = await report({ reportKey: "item_1", pricedAs: "transcription", usage });

        expect(receipt).toMatchObject({ status: "recorded", costNanoUsd: 0 });
        expect(spend.sent[0]).toMatchObject({ cost_nano_usd: 0, usage });
        expect(spend.sent[0]?.model).not.toBe(MODEL);
        expect(isUnpricedRateVersion(spend.sent[0]?.rate_version ?? "")).toBe(true);
      },
    );
  });

  describe("when it is marked final", () => {
    /** @scenario "A final report records its usage and closes the session" */
    it("records the usage as a report and closes on a record with no quantities", async () => {
      const { spend, report, row, sessions } = await openSession();
      const usage = { output_audio_tokens: 80 };

      const receipt = await report({ final: true, usage });

      expect(receipt).toMatchObject({ status: "closed", costNanoUsd: costOf(usage) });
      expect(sessions.reports.map((stored) => stored.reportKey)).toEqual(["final"]);
      expect(spend.sent.map((sent) => sent.gateway_request_id)).toEqual([
        `${SESSION_ID}.final`,
        SESSION_ID,
      ]);
      expect(spend.sent[1]).toMatchObject({ cost_nano_usd: 0, usage: EMPTY_SPEND_USAGE });
      expect(row().status).toBe("CLOSED");
    });

    /** @scenario "A bare close after reports closes the session at what they recorded" */
    it("closes with no further report when it carries no usage", async () => {
      const { spend, report, row, sessions } = await openSession();
      await report({ reportKey: "resp_1", usage: { output_audio_tokens: 80 } });

      const receipt = await report({ final: true });

      expect(receipt).toMatchObject({ status: "closed", costNanoUsd: 0 });
      expect(sessions.reports).toHaveLength(1);
      expect(spend.sent.at(-1)).toMatchObject({
        gateway_request_id: SESSION_ID,
        cost_nano_usd: 0,
        usage: EMPTY_SPEND_USAGE,
      });
      expect(row().closeReason).toBe("usage reported by the client");
    });
  });

  describe("when the client closes a session it never reported usage for", () => {
    const closes: { name: string; input: { final?: boolean; reportKey?: string } }[] = [
      { name: "a bare close", input: { final: true } },
      { name: "a bare close naming a report key", input: { final: true, reportKey: "resp_1" } },
      { name: "a total of zero", input: {} },
    ];
    /** @scenario "A client that closes its session without reporting usage leaves the cost unknown" */
    it.each(closes)("confirms nothing on $name", async ({ input }) => {
      const { spend, sessions, report, row } = await openSession();

      const receipt = await report(input);

      expect(receipt).toMatchObject({ status: "closed", costNanoUsd: 0 });
      expect(spend.sent).toHaveLength(0);
      expect(sessions.reports).toHaveLength(0);
      expect(row()).toMatchObject({
        status: "CLOSED",
        closeReason: "cost unknown: closed without a usage report",
      });
    });

    it("closes one the gateway meters on a record with no quantities", async () => {
      const { spend, report, row } = await openSession({ session: { metering: "gateway" } });

      await report({ final: true });

      expect(spend.sent.map((sent) => sent.gateway_request_id)).toEqual([SESSION_ID]);
      expect(row().status).toBe("CLOSED");
    });
  });

  describe("when the report key has no character a record id may carry", () => {
    it("still records it under a key of its own", async () => {
      const { sessions, report } = await openSession();

      await report({ reportKey: "...", usage: { input_tokens: 1 } });
      await report({ reportKey: "///", usage: { input_tokens: 1 } });

      expect(new Set(sessions.reports.map((stored) => stored.reportKey)).size).toBe(2);
    });
  });
});

describe("the end user a session's spend is recorded under", () => {
  describe("when the mint named an end user", () => {
    /** @scenario "Every spend record of a session carries the mint's end user" */
    it("carries it on a keyed report's record and on the session's own record", async () => {
      const { spend, report, row } = await openSession({ session: { endUserId: END_USER_ID } });

      await report({ reportKey: "resp_1", usage: { output_audio_tokens: 50 } });
      await report({ usage: { output_audio_tokens: 80 } });

      expect(row().endUserId).toBe(END_USER_ID);
      expect(spend.sent.map((sent) => sent.gateway_request_id)).toEqual([
        `${SESSION_ID}.resp_1`,
        SESSION_ID,
      ]);
      expect(spend.sent.map((sent) => sent.end_user_id)).toEqual([END_USER_ID, END_USER_ID]);
    });

    /** @scenario "A late report is attributed to the mint's end user" */
    it("carries it on a report that arrives after the session closed unreported", async () => {
      const { spend, report } = await openSession({ session: { endUserId: END_USER_ID } });
      await report({ final: true });

      await report({ reportKey: "resp_1", usage: { output_audio_tokens: 50 } });

      expect(spend.sent.length).toBeGreaterThan(0);
      expect(spend.sent.every((sent) => sent.end_user_id === END_USER_ID)).toBe(true);
    });
  });

  describe("when the mint named no end user", () => {
    /** @scenario "A session minted with no end user records none" */
    it("records an empty end user id", async () => {
      const { spend, report, row } = await openSession();

      await report({ reportKey: "resp_1", usage: { output_audio_tokens: 50 } });

      expect(row().endUserId).toBeNull();
      expect(spend.sent[0]?.end_user_id).toBe("");
    });
  });
});

describe("a session total, reported with no report key", () => {
  /** @scenario "A session total with no earlier reports confirms the whole total" */
  it("confirms the whole usage on the session's own record and closes", async () => {
    const { spend, report, row } = await openSession();
    const usage = { input_tokens: 10, output_tokens: 5 };

    const receipt = await report({ usage });

    expect(receipt).toMatchObject({
      status: "closed",
      costNanoUsd: costOf(usage),
      sessionCostNanoUsd: costOf(usage),
    });
    expect(spend.sent).toHaveLength(1);
    expect(spend.sent[0]).toMatchObject({
      gateway_request_id: SESSION_ID,
      request_type: "realtime_session",
      usage: { ...EMPTY_SPEND_USAGE, ...usage },
    });
    expect(row().status).toBe("CLOSED");
    expect(row().closeReason).toBe("usage reported by the client");
  });

  /** @scenario "A session total after keyed reports confirms only what they left out" */
  it("confirms only the quantities the reports did not record", async () => {
    const { spend, report } = await openSession();
    await report({ reportKey: "resp_1", usage: { input_audio_tokens: 100, output_tokens: 30 } });
    await report({ reportKey: "resp_2", usage: { input_audio_tokens: 50 } });

    const receipt = await report({
      usage: { input_audio_tokens: 400, output_audio_tokens: 70, output_tokens: 10 },
    });

    const remainder = { input_audio_tokens: 250, output_audio_tokens: 70, output_tokens: 0 };
    expect(receipt).toMatchObject({ status: "closed", costNanoUsd: costOf(remainder) });
    expect(spend.sent.at(-1)).toMatchObject({
      gateway_request_id: SESSION_ID,
      usage: { ...EMPTY_SPEND_USAGE, ...remainder },
      cost_nano_usd: costOf(remainder),
    });
  });

  /** @scenario "The settlement span states the whole call" */
  it("writes one span carrying the reports' sum plus what its own record confirmed", async () => {
    const { spans, report } = await openSession();
    const first = { input_audio_tokens: 100 };
    const second = { output_audio_tokens: 50 };
    await report({ reportKey: "resp_1", usage: first });
    await report({ reportKey: "resp_2", usage: second });
    expect(spans.spans).toHaveLength(0);

    await report({ usage: { input_audio_tokens: 160, output_audio_tokens: 50 } });

    expect(spans.spans).toHaveLength(1);
    const span = spans.spans[0]!;
    const whole = costOf(first) + costOf(second) + costOf({ input_audio_tokens: 60 });
    expect(attr(span, "langwatch.span.cost")).toBeCloseTo(whole / 1_000_000_000, 12);
    expect(attr(span, "gen_ai.usage.input_audio_tokens")).toBe(160);
    expect(attr(span, "gen_ai.usage.output_audio_tokens")).toBe(50);
  });
});

describe("the budget verdict a usage report answers with", () => {
  const usage = { output_audio_tokens: 1000 };

  /** @scenario "A report that takes a blocking budget to its limit says so" */
  it("flags the budget and names its scope and id", async () => {
    const budgets = new LedgerBudgetCheck({ limitNanoUsd: costOf(usage), ledgerNanoUsd: 0 });
    const { report } = await openSession({ budgets });

    const receipt = await report({ reportKey: "resp_1", usage });

    expect(receipt).toMatchObject({
      budget: { exceeded: true, scope: "virtual_key", budgetId: "budget-key" },
    });
    expect(budgets.asked[0]).toMatchObject({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      virtualKeyId: KEY_ID,
      teamId: "team-1",
      principalUserId: "user-1",
      providerKey: "provider-1",
    });
  });

  /** @scenario "A report that exhausts the end user's budget says so" */
  it("reads the budgets for the session's end user and names the attributed_user scope", async () => {
    const budgets = new LedgerBudgetCheck({
      limitNanoUsd: costOf(usage),
      ledgerNanoUsd: 0,
      scope: "attributed_user",
    });
    const { report } = await openSession({ budgets, session: { endUserId: END_USER_ID } });

    const receipt = await report({ reportKey: "resp_1", usage });

    expect(budgets.asked[0]).toMatchObject({ virtualKeyId: KEY_ID, endUserId: END_USER_ID });
    expect(receipt).toMatchObject({
      budget: { exceeded: true, scope: "attributed_user", budgetId: "budget-key" },
    });
  });

  it("reads the budgets with no end user for a session minted without one", async () => {
    const budgets = new LedgerBudgetCheck({ limitNanoUsd: costOf(usage), ledgerNanoUsd: 0 });
    const { report } = await openSession({ budgets });

    await report({ reportKey: "resp_1", usage });

    expect(budgets.asked[0]?.endUserId).toBeNull();
  });

  /** @scenario "The session's recent reports count before the ledger holds them" */
  it("counts the reports of the last minute on top of the ledger's spend", async () => {
    const budgets = new LedgerBudgetCheck({ limitNanoUsd: 3 * costOf(usage), ledgerNanoUsd: 0 });
    const { report } = await openSession({ budgets });
    const now = nowInstant();

    const first = await report({ reportKey: "resp_1", usage, now });
    const second = await report({ reportKey: "resp_2", usage, now: now.add({ seconds: 5 }) });
    const third = await report({ reportKey: "resp_3", usage, now: now.add({ seconds: 10 }) });

    expect(first).toMatchObject({ budget: { exceeded: false } });
    expect(second).toMatchObject({ budget: { exceeded: false } });
    expect(third).toMatchObject({ budget: { exceeded: true } });
    expect(Number(budgets.asked[2]?.projectedCostUsd)).toBeCloseTo(
      (3 * costOf(usage)) / 1_000_000_000,
      9,
    );
  });

  it("stops counting a report once the ledger has had time to hold it", async () => {
    const budgets = new LedgerBudgetCheck({ limitNanoUsd: 2 * costOf(usage), ledgerNanoUsd: 0 });
    const { report } = await openSession({ budgets });
    const now = nowInstant();
    await report({ reportKey: "resp_1", usage, now });

    const later = await report({ reportKey: "resp_2", usage, now: now.add({ minutes: 5 }) });

    expect(later).toMatchObject({ budget: { exceeded: false } });
  });

  /** @scenario "A budget read that fails answers unknown rather than a guess" */
  it("records the report and marks the verdict unknown", async () => {
    const { report, row } = await openSession({ budgets: new FailingBudgetCheck() });

    const receipt = await report({ reportKey: "resp_1", usage });

    expect(receipt).toMatchObject({
      status: "recorded",
      budget: { exceeded: false, unknown: true },
    });
    expect(row().reportCount).toBe(1);
  });

  it("marks the verdict unknown where no budget read is composed", async () => {
    const { report } = await openSession();

    expect(await report({ reportKey: "resp_1", usage })).toMatchObject({
      budget: { exceeded: false, unknown: true },
    });
  });
});

describe("the reconciler, over metered sessions nothing closed", () => {
  describe("when a client-metered session past the window never reported", () => {
    /** @scenario "A client-metered session that never reported closes with its cost unknown" */
    it.each(["realtime", "live", "tts_socket", "stt_socket", "stt_batch"])(
      "confirms nothing for a %s session and closes it",
      async (kind) => {
        const { spend, sessions, reconciler, row, age } = await openSession({ session: { kind } });
        age(PAST_WINDOW_MS);

        const tick = await reconciler.poll();

        expect(tick).toMatchObject({ settled: 1, unreported: 1 });
        expect(sessions.reports).toHaveLength(0);
        expect(spend.sent).toHaveLength(0);
        expect(row()).toMatchObject({
          status: "CLOSED",
          closeReason: "cost unknown: no usage report arrived",
          reportedCostNanoUsd: 0,
        });
      },
    );

    /** @scenario "The span of an unreported session sits at the start of the session" */
    it("writes a span at the mint with no cost, marked as usage not reported", async () => {
      const { spans, reconciler, row, age } = await openSession();
      age(PAST_WINDOW_MS);

      await reconciler.poll();

      expect(spans.spans).toHaveLength(1);
      const span = spans.spans[0]!;
      const mintedNano = String(row().mintedAt.epochMilliseconds * 1_000_000);
      expect(span.span.startTimeUnixNano).toBe(mintedNano);
      expect(span.span.endTimeUnixNano).toBe(mintedNano);
      expect(attr(span, "langwatch.usage_not_reported")).toBe("true");
      expect(attr(span, "langwatch.span.cost")).toBeUndefined();
      expect(attr(span, "gen_ai.usage.input_tokens")).toBeUndefined();
      expect(attr(span, "gen_ai.usage.output_audio_tokens")).toBeUndefined();
    });

    /** @scenario "Each settled session is counted by the reconciler" */
    it("counts it apart from one that recorded reports", async () => {
      const { reserve, report, reconciler, age } = await openSession();
      await report({ reportKey: "resp_1", usage: { input_audio_tokens: 100 } });
      await reserve("session-2");
      age(PAST_WINDOW_MS);
      age(PAST_WINDOW_MS, "session-2");

      expect(await reconciler.poll()).toMatchObject({ settled: 2, unreported: 1 });
    });

    it("settles nothing more on the next tick", async () => {
      const { spend, reconciler, age } = await openSession();
      age(PAST_WINDOW_MS);
      await reconciler.poll();
      const confirmed = spend.sent.length;

      expect(await reconciler.poll()).toMatchObject({ settled: 0, unreported: 0 });
      expect(spend.sent).toHaveLength(confirmed);
    });
  });

  describe("when a client-metered session recorded reports and then went quiet", () => {
    /** @scenario "A session whose reports stopped closes at what was recorded" */
    it("closes on a record with no quantities and records nothing more", async () => {
      const { spend, spans, sessions, report, reconciler, row, age } = await openSession();
      const usage = { input_audio_tokens: 100 };
      await report({ reportKey: "resp_1", usage });
      age(PAST_WINDOW_MS);

      const tick = await reconciler.poll();

      expect(tick).toMatchObject({ settled: 1, unreported: 0 });
      expect(sessions.reports.map((stored) => stored.reportKey)).toEqual(["resp_1"]);
      expect(spend.sent.at(-1)).toMatchObject({
        gateway_request_id: SESSION_ID,
        cost_nano_usd: 0,
        usage: EMPTY_SPEND_USAGE,
      });
      expect(row().status).toBe("CLOSED");
      expect(row().closeReason).toBe("closed by window; reported usage stands");
      expect(row().reportedCostNanoUsd).toBe(costOf(usage));
      expect(spans.spans[0]?.span.endTimeUnixNano).toBe(
        String(row().lastReportAt!.epochMilliseconds * 1_000_000),
      );
    });
  });

  describe("when the session is metered by the gateway", () => {
    /** @scenario "A gateway-metered session with no reports closes at nothing" */
    it("closes at what was recorded", async () => {
      const { sessions, reconciler, row, age } = await openSession({
        session: { metering: "gateway" },
      });
      age(PAST_WINDOW_MS);

      const tick = await reconciler.poll();

      expect(tick).toMatchObject({ settled: 1, unreported: 0 });
      expect(sessions.reports).toHaveLength(0);
      expect(row().status).toBe("CLOSED");
      expect(row().reportedCostNanoUsd).toBe(0);
    });
  });

  describe("when the key's next mint expired the session under the cap lock", () => {
    /** @scenario "A session expired under the cap lock is still settled" */
    it("settles the expired session and closes it", async () => {
      const { reserve, reconciler, row, age } = await openSession({
        maxOpenSessions: { [KEY_ID]: 1 },
      });
      age(PAST_WINDOW_MS);
      await reserve("session-2");
      expect(row().status).toBe("EXPIRED");

      const tick = await reconciler.poll();

      expect(tick).toMatchObject({ settled: 1, unreported: 1 });
      expect(row().status).toBe("CLOSED");
      expect(row("session-2").status).toBe("OPEN");
    });
  });

  describe("when the gateway released the session because its credential was never used", () => {
    /** @scenario "A session released by the gateway is not settled" */
    it("leaves it released and charges nothing", async () => {
      const { spend, collaborators, reconciler, row, age } = await openSession();
      await operations.releaseRealtimeSession({
        sessionId: SESSION_ID,
        projectId: PROJECT_ID,
        status: "EXPIRED",
        reason: "the credential expired unused",
        collaborators,
      });
      age(PAST_WINDOW_MS);

      const tick = await reconciler.poll();

      expect(tick).toMatchObject({ settled: 0, unreported: 0 });
      expect(spend.sent).toHaveLength(0);
      expect(row().status).toBe("EXPIRED");
    });
  });

  describe("when the session was booked without a kind", () => {
    /** @scenario "A session booked without a kind is left to the vendor report" */
    it("expires it as before and charges nothing", async () => {
      const { spend, reconciler, row, age } = await openSession({
        session: { kind: undefined, metering: undefined },
      });
      age(PAST_WINDOW_MS);

      const tick = await reconciler.poll();

      expect(tick).toMatchObject({ expired: 1, settled: 0, unreported: 0 });
      expect(spend.sent).toHaveLength(0);
      expect(row().status).toBe("EXPIRED");
    });
  });

  describe("when a live session the gateway holds has gone silent", () => {
    /** @scenario "A gateway-held session that went silent is closed at its recorded usage" */
    it("closes it for the reason that the gateway lost it", async () => {
      // A duration-priced catalog id, so the recorded seconds carry a cost.
      const { spend, sessions, report, reconciler, row } = await openSession({
        session: { kind: "live", metering: "gateway", model: TRANSCRIPTION_MODEL },
      });
      const usage = { audio_ms: 30_000 };
      const reportedAt = nowInstant().subtract({ minutes: 4 });
      await report({ reportKey: "u-30", usage, now: reportedAt });

      const tick = await reconciler.poll();

      expect(tick).toMatchObject({ settled: 1, unreported: 0 });
      expect(sessions.reports.map((stored) => stored.reportKey)).toEqual(["u-30"]);
      expect(spend.sent.at(-1)).toMatchObject({ gateway_request_id: SESSION_ID, cost_nano_usd: 0 });
      expect(row().status).toBe("CLOSED");
      expect(row().closeReason).toBe("gateway lost the session; closed at recorded usage");
      expect(costOf(usage, TRANSCRIPTION_MODEL)).toBeGreaterThan(0);
      expect(row().reportedCostNanoUsd).toBe(costOf(usage, TRANSCRIPTION_MODEL));
    });

    it("leaves one that reported within three minutes open", async () => {
      const { report, reconciler, row } = await openSession({
        session: { kind: "live", metering: "gateway" },
      });
      await report({ reportKey: "u-30", usage: { audio_ms: 30_000 } });

      expect(await reconciler.poll()).toMatchObject({ settled: 0 });
      expect(row().status).toBe("OPEN");
    });

    /** @scenario "A gateway-metered call still reporting past the open window stays open" */
    it("leaves one past the open window open while it keeps reporting", async () => {
      const { report, reconciler, row, age, collaborators } = await openSession({
        session: { kind: "live", metering: "gateway" },
      });
      age(PAST_WINDOW_MS);
      await report({ reportKey: "u-3660", usage: { audio_ms: 10_000 } });
      await operations.expireStaleRealtimeSessions({ collaborators });

      expect(await reconciler.poll()).toMatchObject({ settled: 0 });
      expect(row().status).toBe("OPEN");
    });

    /** @scenario "A report that measured nothing only marks the session as heard from" */
    it("records no spend for a report that measured nothing, and counts it as heard from", async () => {
      const { spend, sessions, report, row } = await openSession({
        session: { kind: "realtime", metering: "gateway" },
      });

      const receipt = await report({ reportKey: "hb-60", usage: {} });

      expect(receipt).toMatchObject({ status: "recorded", costNanoUsd: 0 });
      expect(spend.sent).toHaveLength(0);
      expect(sessions.reports).toHaveLength(0);
      expect(row().lastReportAt).not.toBeNull();
    });

    it("leaves a silent session the client meters to the open window", async () => {
      const { reconciler, row, age } = await openSession({
        session: { kind: "live", metering: "client" },
      });
      age(4 * 60_000);

      expect(await reconciler.poll()).toMatchObject({ settled: 0 });
      expect(row().status).toBe("OPEN");
    });
  });
});

describe("a report that arrives after its session closed unreported", () => {
  const usage = { input_audio_tokens: 100, output_audio_tokens: 50 };

  /** @scenario "A late keyed report is recorded on a session that closed unreported" */
  it("records it once and confirms the session's own record at nothing", async () => {
    const { spend, reconciler, report, row, age } = await openSession();
    age(PAST_WINDOW_MS);
    await reconciler.poll();

    const receipt = await report({ reportKey: "resp_1", usage });
    const again = await report({ reportKey: "resp_1", usage });
    const next = await report({ reportKey: "resp_2", usage });

    expect(receipt).toMatchObject({
      status: "recorded",
      costNanoUsd: costOf(usage),
      sessionCostNanoUsd: costOf(usage),
    });
    expect(again).toMatchObject({ status: "duplicate", costNanoUsd: 0 });
    expect(next).toMatchObject({ status: "recorded", sessionCostNanoUsd: 2 * costOf(usage) });
    expect(spend.sent.slice(0, 2)).toMatchObject([
      { gateway_request_id: `${SESSION_ID}.resp_1`, cost_nano_usd: costOf(usage) },
      { gateway_request_id: SESSION_ID, cost_nano_usd: 0, usage: EMPTY_SPEND_USAGE },
    ]);
    expect(row()).toMatchObject({
      status: "CLOSED",
      closeReason: "usage reported after the session closed",
      reportedCostNanoUsd: 2 * costOf(usage),
    });
  });

  /** @scenario "A late session total is recorded once" */
  it("records what the reports left out and then takes no more", async () => {
    const { sessions, report, row } = await openSession();
    await report({ final: true });
    await report({ reportKey: "resp_1", usage: { input_audio_tokens: 100 } });

    const total = await report({ usage });
    const after = await report({ reportKey: "resp_9", usage });

    expect(total).toMatchObject({
      status: "closed",
      costNanoUsd: costOf({ output_audio_tokens: 50 }),
      sessionCostNanoUsd: costOf(usage),
    });
    expect(after).toMatchObject({ status: "already_closed", costNanoUsd: 0 });
    expect(sessions.reports.map((stored) => stored.reportKey)).toEqual(["resp_1", "session.total"]);
    expect(row().closeReason).toBe("usage reported by the client");
  });

  /** @scenario "A late total the reports already covered ends the session" */
  it("closes on a total that adds no usage, and then takes no more", async () => {
    const { spend, report, row } = await openSession();
    await report({ final: true });
    await report({ reportKey: "resp_1", usage });
    const priced = () => spend.sent.filter((record) => record.cost_nano_usd > 0).length;

    const total = await report({ usage });
    const after = await report({ reportKey: "resp_9", usage });

    expect(total).toMatchObject({
      status: "closed",
      costNanoUsd: 0,
      sessionCostNanoUsd: costOf(usage),
    });
    expect(after).toMatchObject({ status: "already_closed", costNanoUsd: 0 });
    expect(priced()).toBe(1);
    expect(row().closeReason).toBe("usage reported by the client");
  });

  it("keeps a client's own key named final apart from the total", async () => {
    const { report } = await openSession();
    await report({ final: true });
    await report({ reportKey: "final", usage: { input_audio_tokens: 100 } });

    const total = await report({ usage });

    expect(total).toMatchObject({
      status: "closed",
      costNanoUsd: costOf({ output_audio_tokens: 50 }),
      sessionCostNanoUsd: costOf(usage),
    });
  });

  it("answers closed when a report sent again is now marked final", async () => {
    const { report } = await openSession();
    await report({ final: true });
    await report({ reportKey: "resp_1", usage });

    const last = await report({ reportKey: "resp_1", usage, final: true });

    expect(last).toMatchObject({ status: "closed", costNanoUsd: 0 });
    expect(await report({ reportKey: "resp_2", usage })).toMatchObject({
      status: "already_closed",
    });
  });

  /** @scenario "A late report with no known cost leaves the trace's cost unknown" */
  it("names the unpriced model on its span and does not say the usage was reported", async () => {
    const { spans, report } = await openSession();
    await report({ final: true });

    await report({ reportKey: "item_1", pricedAs: "transcription", usage: { audio_ms: 1000 } });

    const late = spans.spans[1];
    if (!late) throw new Error("the late report wrote no span");
    expect(attr(late, "gen_ai.request.model")).not.toBe(MODEL);
    expect(attr(late, "langwatch.span.cost")).toBe(0);
    expect(attr(late, "langwatch.usage_reported_late")).toBeUndefined();
  });

  /** @scenario "A late total with no known cost leaves the trace's cost unknown" */
  it("does not say the usage was reported for a total on a model with no price", async () => {
    const { spans, spend, report } = await openSession({
      session: { model: "openai/a-voice-model-with-no-price" },
    });
    await report({ final: true });

    await report({ usage });

    const late = spans.spans[1];
    if (!late) throw new Error("the late total wrote no span");
    expect(isUnpricedRateVersion(spend.sent.at(-1)?.rate_version ?? "")).toBe(true);
    expect(attr(late, "gen_ai.request.model")).toBe("openai/a-voice-model-with-no-price");
    expect(attr(late, "langwatch.usage_reported_late")).toBeUndefined();
  });

  /** @scenario "A late report writes its own span" */
  it("writes a second span at the mint, with the report's cost", async () => {
    const { spans, report, row } = await openSession();
    await report({ final: true });

    await report({ reportKey: "resp_1", usage, durationMs: 42_000 });

    expect(spans.spans).toHaveLength(2);
    const [closing, late] = spans.spans as [
      RecordingSpanIngestion["spans"][number],
      RecordingSpanIngestion["spans"][number],
    ];
    const mintedMs = row().mintedAt.epochMilliseconds;
    expect(late.span.spanId).not.toBe(closing.span.spanId);
    expect(late.span.startTimeUnixNano).toBe(String(mintedMs * 1_000_000));
    expect(late.span.endTimeUnixNano).toBe(String((mintedMs + 42_000) * 1_000_000));
    expect(attr(late, "langwatch.span.cost")).toBeCloseTo(costOf(usage) / 1_000_000_000, 12);
    expect(attr(late, "langwatch.usage_reported_late")).toBe("true");
    expect(attr(late, "langwatch.usage_not_reported")).toBeUndefined();
  });

  /** @scenario "A late close with no usage changes nothing" */
  it("answers already closed to a close with no usage", async () => {
    const { spend, report, row } = await openSession();
    await report({ final: true });

    const again = await report({ final: true });

    expect(again).toMatchObject({ status: "already_closed", costNanoUsd: 0 });
    expect(spend.sent).toHaveLength(0);
    expect(row().closeReason).toBe("cost unknown: closed without a usage report");
  });
});

describe("a reservation on a key with sessions nothing was reported for", () => {
  /** Books `count` more sessions and answers what each reservation said. */
  const bookMany = async (
    { reserve }: Awaited<ReturnType<typeof openSession>>,
    { count, session }: { count: number; session?: Partial<ReserveInput> },
  ) => {
    const answers = [];
    for (let index = 0; index < count; index += 1) {
      answers.push(await reserve(`more-${session?.endUserId ?? ""}-${index}`, session));
    }
    return answers;
  };

  it("warns from the twentieth on and books every session", async () => {
    const world = await openSession({ budgets: new ReservationBudgets([{}]) });

    const answers = await bookMany(world, { count: 30 });

    // The first session was booked by the world, so these are the 2nd to the 31st.
    expect(answers[17]).toEqual({ ok: true });
    expect(answers[18]).toEqual({ ok: true, unreported: { count: 20 } });
    expect(answers[29]).toEqual({ ok: true, unreported: { count: 31 } });
    expect(world.sessions.rows.size).toBe(31);
  });

  it("takes a session out of the count for a report, and not for a bare close", async () => {
    const world = await openSession({ budgets: new ReservationBudgets([{}]) });
    await bookMany(world, { count: 24 });

    await world.report({ final: true });
    expect(await world.reserve("after-close")).toEqual({ ok: true, unreported: { count: 26 } });

    await world.report({ reportKey: "resp_1", usage: { input_audio_tokens: 1 } });
    expect(await world.reserve("after-report")).toEqual({ ok: true, unreported: { count: 26 } });
  });

  /** @scenario "A key without a blocking budget is not warned" */
  it("does not warn a key whose only budget warns", async () => {
    const world = await openSession({ budgets: new ReservationBudgets([{ onBreach: "WARN" }]) });

    const answers = await bookMany(world, { count: 30 });

    expect(answers.every((answer) => answer.ok && !answer.unreported)).toBe(true);
  });

  /** @scenario "A budget for one provider counts only that provider's sessions" */
  it("leaves another provider's sessions out of a budget that filters on one", async () => {
    const world = await openSession({
      session: { modelProviderId: "provider-2" },
      budgets: new ReservationBudgets([{ providerKey: "provider-1" }]),
    });
    await bookMany(world, { count: 24 });

    expect(await world.reserve("own", { modelProviderId: "provider-1" })).toEqual({ ok: true });
  });

  /** @scenario "Sessions before the budget's period or its creation do not count" */
  it("leaves out the sessions from before the budget was created", async () => {
    const world = await openSession({
      budgets: new ReservationBudgets([{ createdAt: nowInstant().subtract({ hours: 1 }) }]),
    });
    await bookMany(world, { count: 24 });
    for (const id of world.sessions.rows.keys()) world.age(2 * 60 * 60_000, id);

    expect(await world.reserve("next")).toEqual({ ok: true });
  });

  /** @scenario "A budget per end user counts only that end user's sessions" */
  it("counts one end user's sessions under a budget per end user", async () => {
    const world = await openSession({
      session: { endUserId: "alice" },
      budgets: new ReservationBudgets([{ scopeType: "ATTRIBUTED_USER" }]),
    });
    await bookMany(world, { count: 24 });

    expect(await world.reserve("alice-26")).toEqual({ ok: true, unreported: { count: 26 } });
    expect(await world.reserve("bob-1", { endUserId: "bob" })).toEqual({ ok: true });
  });

  /** @scenario "Gateway-metered and hosted-agent sessions are not counted" */
  it("reads no budgets for a session the gateway or the vendor measures", async () => {
    const budgets = new ReservationBudgets([{}]);
    const world = await openSession({ budgets, session: { metering: "gateway" } });

    await world.reserve("hosted-1", { metering: undefined, kind: "convai", vendor: "elevenlabs" });

    expect(budgets.resolved).toHaveLength(0);
    expect(world.sessions.rows.size).toBe(2);
  });

  /** @scenario "A budget read that fails does not refuse the session" */
  it("books the session when the budgets cannot be read", async () => {
    const world = await openSession({
      budgets: {
        checkBudget: async () => {
          throw new Error("the budget store is unreachable");
        },
        resolveApplicableBudgets: async () => {
          throw new Error("the budget store is unreachable");
        },
      },
    });

    expect(world.row().status).toBe("OPEN");
  });

  it("does not count a session settled before its cost could be unknown", async () => {
    const world = await openSession({ budgets: new ReservationBudgets([{}]) });
    await bookMany(world, { count: 24 });
    for (const [id, row] of world.sessions.rows) {
      world.sessions.rows.set(id, {
        ...row,
        status: "CLOSED",
        closeReason: "usage reported by the client",
      });
    }

    expect(await world.reserve("next")).toEqual({ ok: true });
  });

  it("still counts a session the open window expired", async () => {
    const world = await openSession({ budgets: new ReservationBudgets([{}]) });
    await bookMany(world, { count: 24 });
    for (const [id, row] of world.sessions.rows) {
      world.sessions.rows.set(id, {
        ...row,
        status: "EXPIRED",
        closeReason: REALTIME_EXPIRY_CLOSE_REASON,
      });
    }

    expect(await world.reserve("next")).toEqual({ ok: true, unreported: { count: 26 } });
  });
});

describe("a bare close and the only usage report at the same moment", () => {
  const usage = { output_audio_tokens: 500 };
  const spanKinds = (spans: RecordingSpanIngestion) =>
    spans.spans.map((span) => attr(span, "langwatch.span.cost") ?? "not known");

  /** @scenario "A close and the only report arrive at the same moment" */
  it("closes at the report when the report is stored first", async () => {
    const world = await openSession();
    const close = world.sessions.close.bind(world.sessions);
    world.sessions.close = async (input) => {
      world.sessions.close = close;
      await world.report({ reportKey: "resp_1", usage });
      return close(input);
    };

    const receipt = await world.report({ final: true });

    expect(receipt).toMatchObject({ status: "closed", costNanoUsd: 0 });
    expect(world.row()).toMatchObject({
      status: "CLOSED",
      closeReason: "usage reported by the client",
      reportCount: 1,
    });
    expect(world.spend.sent.map((sent) => sent.gateway_request_id)).toEqual([
      `${SESSION_ID}.resp_1`,
      SESSION_ID,
    ]);
    expect(spanKinds(world.spans)).toEqual([expect.any(Number)]);
  });

  it("settles the sweep's session at the report when the report is stored first", async () => {
    const world = await openSession();
    world.age(PAST_WINDOW_MS);
    const close = world.sessions.close.bind(world.sessions);
    world.sessions.close = async (input) => {
      world.sessions.close = close;
      await world.report({ reportKey: "resp_1", usage });
      return close(input);
    };

    await world.reconciler.poll();

    expect(world.row()).toMatchObject({
      status: "CLOSED",
      closeReason: "closed by window; reported usage stands",
      reportCount: 1,
    });
    expect(spanKinds(world.spans)).toEqual([expect.any(Number)]);
  });

  it("restates the session when the close is stored first", async () => {
    const world = await openSession();
    const recordReport = world.sessions.recordReport.bind(world.sessions);
    world.sessions.recordReport = async (input) => {
      world.sessions.recordReport = recordReport;
      await world.report({ final: true });
      return recordReport(input);
    };

    const receipt = await world.report({ reportKey: "resp_1", usage });

    expect(receipt).toMatchObject({ status: "recorded" });
    expect(world.row()).toMatchObject({
      status: "CLOSED",
      closeReason: "usage reported after the session closed",
      reportCount: 1,
    });
    expect(world.spend.sent.map((sent) => sent.gateway_request_id)).toEqual([
      `${SESSION_ID}.resp_1`,
      SESSION_ID,
    ]);
    expect(spanKinds(world.spans)).toEqual(["not known", expect.any(Number)]);
  });

  it("restates the session for a total confirmed while the close is stored", async () => {
    const world = await openSession();
    const close = world.sessions.close.bind(world.sessions);
    world.sessions.close = async (input) => {
      world.sessions.close = close;
      await world.report({ final: true });
      return close(input);
    };

    const receipt = await world.report({ usage });

    const cost = world.spend.sent[0]!.cost_nano_usd;
    expect(world.spend.sent).toHaveLength(1);
    expect(receipt).toMatchObject({ status: "closed", costNanoUsd: cost });
    expect(world.row()).toMatchObject({
      closeReason: "usage reported by the client",
      reportedCostNanoUsd: cost,
    });
    expect(spanKinds(world.spans)).toEqual(["not known", expect.any(Number)]);
  });

  it("confirms a total once when its settlement fails and the total is sent again", async () => {
    const world = await openSession();
    const close = world.sessions.close.bind(world.sessions);
    let attempts = 0;
    world.sessions.close = async (input) => {
      attempts += 1;
      if (attempts === 1) await world.report({ final: true });
      if (input.restates) {
        world.sessions.close = close;
        throw new Error("the database is unreachable");
      }
      return close(input);
    };
    await expect(world.report({ usage })).rejects.toThrow("unreachable");

    const receipt = await world.report({ usage });

    const cost = world.spend.sent[0]!.cost_nano_usd;
    expect(new Set(world.spend.sent.map((sent) => sent.gateway_request_id))).toEqual(
      new Set([SESSION_ID]),
    );
    expect(receipt).toMatchObject({ status: "closed", costNanoUsd: cost });
    expect(world.row()).toMatchObject({
      closeReason: "usage reported by the client",
      reportedCostNanoUsd: cost,
    });
    expect(spanKinds(world.spans)).toEqual(["not known", expect.any(Number)]);
  });

  it("writes a report's span when its settlement fails and the report is sent again", async () => {
    const world = await openSession();
    const recordReport = world.sessions.recordReport.bind(world.sessions);
    const findForReport = world.sessions.findForReport.bind(world.sessions);
    world.sessions.recordReport = async (input) => {
      world.sessions.recordReport = recordReport;
      await world.report({ final: true });
      world.sessions.findForReport = async () => {
        world.sessions.findForReport = findForReport;
        throw new Error("the database is unreachable");
      };
      return recordReport(input);
    };
    await expect(world.report({ reportKey: "resp_1", usage })).rejects.toThrow("unreachable");

    const again = await world.report({ reportKey: "resp_1", usage });
    await world.report({ reportKey: "resp_1", usage });

    expect(again).toMatchObject({ status: "duplicate", costNanoUsd: 0 });
    expect(world.row().closeReason).toBe("usage reported after the session closed");
    expect(spanKinds(world.spans)).toEqual(["not known", expect.any(Number)]);
  });
});
