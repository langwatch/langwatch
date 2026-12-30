/**
 * @vitest-environment node
 * The long-context repricing steps run end to end: a worker installing coding-agent over memory
 * stores, eventing's real replay engine over a seeded log, priced by the committed catalogue.
 * @see modules/coding-agent/specs/coding-agent-long-context-cost-replay.feature
 */
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import {
  CodingAgentApi,
  SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
} from "@langwatch/coding-agent-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { GovernanceRestApi } from "@langwatch/enterprise-governance-contract";
import {
  aggregateKey,
  type CutoffInfo,
  EventSourcing,
  InMemoryProcessStore,
  type OccurredAtBounds,
  type ReplayEvent,
  type ReplayEventSource,
  ReplayService,
} from "@langwatch/eventing";
import { IDLE_REPLAY_CLAIMS_INDEX } from "@langwatch/eventing/testing";
import { GithubApi } from "@langwatch/github-contract";
import { MetricApi } from "@langwatch/metric-contract";
import { llmModels } from "@langwatch/model-provider-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { TraceApi } from "@langwatch/trace-contract";
import {
  isMigrationStep,
  type MigrationStep,
  type MigrationStepReport,
  PROJECTION_REPLAY_FROM_START,
} from "@langwatch/upgrade/step";
import { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { codingAgentProcessModule } from "../coding-agent.module.ts";
import { ClaudeAnswersTraceCanonicalisation } from "./fixtures/trace-canonicalisation.fixture.ts";

const SESSION_STEP_ID = "coding-agent:reprice-long-context-session-costs";
const CALLS_STEP_ID = "coding-agent:reprice-long-context-call-costs";
const PROJECT = "project-1";
const SESSION_ID = "5d1e7c2a-0b3f-4a8e-9c61-long-context";
const RECENT_SESSION_ID = "8a4f0d1e-6b2c-4f3a-9e70-recent-call";
const SESSION_LANE = "codingAgentSession";
const FROM_START = PROJECTION_REPLAY_FROM_START;
const STARTED_MS = 1_765_000_000_000;
/** Claude Haiku 5.5's long-context rates, read, not pinned: the weekly sync may change them. */
const LONG = llmModels.models["anthropic/claude-haiku-5-5"]!.pricing.tiers![0]!;
const WITHOUT_WRITES_USD =
  2_000 * LONG.inputCostPerToken! +
  1_000 * LONG.outputCostPerToken! +
  140_000 * LONG.inputCacheReadPerToken!;
/** The call with 8,000 hour-long cache writes. */
const LONG_CONTEXT_COST_USD = WITHOUT_WRITES_USD + 8_000 * LONG.inputCacheWrite1hPerToken!;
/** The same call with its 8,000 writes at the five-minute rate. */
const FIVE_MINUTE_WRITES_COST_USD = WITHOUT_WRITES_USD + 8_000 * LONG.inputCacheWritePerToken!;

type Discovered = Awaited<ReturnType<ReplayEventSource["discoverAffectedAggregates"]>>[number];
type Matching = { eventTypes: readonly string[]; sinceMs?: number; tenantId?: string };
type OfAggregates = { tenantId: string; aggregateIds: string[]; eventTypes: readonly string[] };

/** The coding-agent log, answering the reads the replay engine makes. */
class SeededCodingAgentLog implements ReplayEventSource {
  constructor(private readonly events: ReplayEvent[]) {}

  private matching({ eventTypes, sinceMs, tenantId }: Matching): ReplayEvent[] {
    return this.events.filter(
      (event) =>
        eventTypes.includes(event.type) &&
        (sinceMs === undefined || event.timestamp >= sinceMs) &&
        (tenantId === undefined || event.tenantId === tenantId),
    );
  }

  private ofAggregates(input: OfAggregates): ReplayEvent[] {
    return this.matching(input)
      .filter((event) => input.aggregateIds.includes(event.aggregateId))
      .toSorted((a, b) => a.timestamp - b.timestamp);
  }

  async discoverAffectedAggregates(input: Matching): Promise<Discovered[]> {
    const byKey = new Map<string, Discovered>();
    for (const event of this.matching(input)) {
      byKey.set(aggregateKey(event), {
        tenantId: event.tenantId,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        eventTypes: [event.type],
      });
    }
    return [...byKey.values()];
  }

  async countEventsForAggregates(input: Matching): Promise<number> {
    return this.matching(input).length;
  }

  async getBoundedCutoffs(
    input: OfAggregates,
  ): Promise<{ cutoffs: Map<string, CutoffInfo>; occurredAtBounds: OccurredAtBounds | undefined }> {
    const cutoffs = new Map<string, CutoffInfo>();
    const selected = this.ofAggregates(input);
    for (const event of selected) {
      const current = cutoffs.get(aggregateKey(event));
      if (!current || event.timestamp > current.timestamp) {
        cutoffs.set(aggregateKey(event), { timestamp: event.timestamp, eventId: event.id });
      }
    }
    if (selected.length === 0) return { cutoffs, occurredAtBounds: undefined };
    const occurred = selected.map((event) => event.occurredAt);
    return {
      cutoffs,
      occurredAtBounds: { minMs: Math.min(...occurred), maxMs: Math.max(...occurred) },
    };
  }

  async streamEventsForAggregates(
    input: OfAggregates & {
      cutoffs: Map<string, CutoffInfo>;
      onEvent: (event: ReplayEvent) => void | Promise<void>;
    },
  ): Promise<{ eventsApplied: number }> {
    const selected = this.ofAggregates(input).filter((event) => {
      const cutoff = input.cutoffs.get(aggregateKey(event));
      return cutoff !== undefined && event.timestamp <= cutoff.timestamp;
    });
    for (const event of selected) await input.onEvent(event);
    return { eventsApplied: selected.length };
  }

  async loadAggregateEvents(
    input: OfAggregates & { maxCutoff: CutoffInfo; cursor?: CutoffInfo; batchSize: number },
  ): Promise<ReplayEvent[]> {
    return this.ofAggregates(input)
      .filter((event) => event.timestamp <= input.maxCutoff.timestamp)
      .filter((event) => input.cursor === undefined || event.timestamp > input.cursor.timestamp)
      .slice(0, input.batchSize);
  }
}

/** One model-call span's facts, as the session pipeline stored them. */
function spanFacts({
  agent,
  name,
  scopeName,
  facts,
  sessionId = SESSION_ID,
  atMs = STARTED_MS,
}: {
  agent: string;
  name: string;
  scopeName: string;
  facts: Record<string, string | number>;
  sessionId?: string;
  atMs?: number;
}): ReplayEvent {
  return {
    id: `evt-${agent}-${sessionId}-call`,
    aggregateId: sessionId,
    aggregateType: "coding_agent_session",
    tenantId: PROJECT,
    createdAt: atMs,
    timestamp: atMs,
    occurredAt: atMs,
    type: SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
    version: "2025-01-01",
    idempotencyKey: `evt-${agent}-${sessionId}-call`,
    data: {
      tenantId: PROJECT,
      sessionId,
      sessionKeySource: "provider",
      agent,
      occurredAt: atMs,
      traceId: "c1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6",
      spanId: `${agent}-call`,
      name,
      startTimeUnixMs: atMs,
      endTimeUnixMs: atMs + 1_000,
      statusCode: 0,
      facts,
      scopeName,
    },
  };
}

/** A Claude Code main-thread Haiku 5.5 call that read 150,000 prompt tokens. */
function claudeCodeCallOf({ sessionId, atMs }: { sessionId?: string; atMs?: number }) {
  return spanFacts({
    agent: "claude_code",
    name: "claude_code.llm_request",
    scopeName: "com.anthropic.claude_code.tracing",
    sessionId,
    atMs,
    facts: {
      model: "claude-haiku-5-5",
      input_tokens: 2_000,
      output_tokens: 1_000,
      cache_read_tokens: 140_000,
      cache_creation_tokens: 8_000,
      "llm_request.context": "interaction",
    },
  });
}

const claudeCodeCall = claudeCodeCallOf({});

/** The same call in another session, stamped after the cursor a pass completes through. */
const recentClaudeCodeCall = () =>
  claudeCodeCallOf({ sessionId: RECENT_SESSION_ID, atMs: Date.now() });

/** The same prompt from pi, whose calls ride spans alone and so write their own per-call rows. */
const piCall = spanFacts({
  agent: "pi",
  name: "pi.ai.request",
  scopeName: "pi",
  facts: {
    "pi.session.id": SESSION_ID,
    "gen_ai.request.model": "claude-haiku-5-5",
    "gen_ai.usage.input_tokens": 2_000,
    "gen_ai.usage.output_tokens": 1_000,
    "gen_ai.usage.cache_read.input_tokens": 140_000,
    "gen_ai.usage.cache_creation.input_tokens": 8_000,
  },
});

/** Trace's Claude-call answers, as the fold asks them through the trace peer. */
function tracePeer(): TraceApi {
  const answers = ClaudeAnswersTraceCanonicalisation.create();
  return createApiFixture<TraceApi>({
    classifyClaudeCall: (input) => answers.classifyClaudeCall(input),
    deriveClaudeResponseContent: (input) => answers.deriveClaudeResponseContent(input),
    canonicalizeSpanAttributes: () => answers.canonicalizeSpanAttributes(),
  });
}

/** Data retention's answers for the tenant whose rows the refold stamps. */
function retentionPeer(): DataRetentionApi {
  return createApiFixture<DataRetentionApi>({
    getPlatformDefaultRetentionDays: () => 30,
    getResolvedForProject: async () => ({ traces: 30, scenarios: 30, experiments: 30 }),
  });
}

/** A worker installing coding-agent over memory stores, whose eventing replays the seeded log. */
async function bootWorker({ log }: { log: ReplayEvent[] }) {
  const eventing = new EventSourcing({
    enabled: false,
    processStore: InMemoryProcessStore.createForTesting(),
    replayEngine: () => ({
      service: new ReplayService({
        claims: IDLE_REPLAY_CLAIMS_INDEX,
        eventSource: new SeededCodingAgentLog(log),
        redis: memoryRedisDouble({
          script: { hdel: async () => 0, hlen: async () => 0, lpush: async () => 0 },
        }),
      }),
      close: async () => undefined,
    }),
  });
  const stores = memoryStores();
  const resolver = SecretsResolver.over(SecretsChain.start({ environment: {} }));
  const runtime = await bootInstalledProcess({
    role: "worker",
    modules: [codingAgentProcessModule],
    config: { "coding-agent": { foldCacheTtlSeconds: 300 } },
    stores: {
      tier: stores.tier,
      order: [...stores.order, "eventing"],
      read: (name: string) => (name === "eventing" ? eventing : stores.read(name)),
    },
    secrets: (owner, declared) => resolver.scopeTo(owner, declared),
    peers: [
      testPeer({ token: TraceApi, instance: tracePeer() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
      testPeer({ token: GithubApi, instance: createApiFixture<GithubApi>() }),
      testPeer({ token: MetricApi, instance: createApiFixture<MetricApi>() }),
      testPeer({ token: DataRetentionApi, instance: retentionPeer() }),
      testPeer({ token: AuthzApi, instance: createApiFixture<AuthzApi>() }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
      testPeer({ token: AuditLogApi, instance: createApiFixture<AuditLogApi>() }),
      testPeer({ token: GovernanceRestApi, instance: createApiFixture<GovernanceRestApi>() }),
    ],
  });
  const stepOf = (id: string) =>
    runtime.migrationSteps(isMigrationStep).find((step) => step.id === id);
  return { runtime, stepOf };
}

/** The cursor a report or checkpoint names, as epoch milliseconds for ordering. */
function cursorMsOf(report: MigrationStepReport | undefined): number {
  return Date.parse(String(report?.replayedThrough));
}

/** Runs a step to completion from where `resumeFrom` left off, keeping each checkpoint saved. */
async function runStep({
  step,
  resumeFrom = null,
  dryRun = false,
}: {
  step: MigrationStep | undefined;
  resumeFrom?: MigrationStepReport | null;
  dryRun?: boolean;
}): Promise<{ report: MigrationStepReport | undefined; saved: MigrationStepReport[] }> {
  const saved: MigrationStepReport[] = [];
  const report = await step?.run({
    log: { info: () => undefined, warn: () => undefined },
    checkpoint: { resumeFrom, save: async ({ report: next }) => void saved.push(next) },
    dryRun,
    signal: new AbortController().signal,
  });
  return { report, saved };
}

describe("given a worker installing coding-agent over a log holding a long Haiku call", () => {
  describe("given the steps the coding-agent module declares", () => {
    /** @scenario "The upgrade declares a background refold of the session and session events lanes" */
    it("are background data steps under their ids that wait for the old writers to go", async () => {
      const { runtime, stepOf } = await bootWorker({ log: [claudeCodeCall] });

      try {
        const steps = [stepOf(SESSION_STEP_ID), stepOf(CALLS_STEP_ID)];

        expect(steps).toMatchObject([
          { id: SESSION_STEP_ID, kind: "data", mode: "background", needsOldWritersGone: true },
          { id: CALLS_STEP_ID, kind: "data", mode: "background", needsOldWritersGone: true },
        ]);
        expect(steps.every((step) => (step?.description.length ?? 0) > 0)).toBe(true);
      } finally {
        await runtime.stop();
      }
    });

    /** @scenario "The upgrade declares a background refold of the session and session events lanes" */
    it("replay the lane from the start, then once more from the cursor the first pass completed", async () => {
      const { runtime, stepOf } = await bootWorker({
        log: [claudeCodeCall, recentClaudeCodeCall()],
      });

      try {
        const { report, saved } = await runStep({ step: stepOf(SESSION_STEP_ID) });
        const cursor = saved[1]?.replayedThrough;
        const origin = { lane: SESSION_LANE, replayedSince: FROM_START };

        expect(saved).toEqual([
          { ...origin, replayedThrough: FROM_START, done: 1, total: 1 },
          { ...origin, replayedThrough: cursor },
          { ...origin, replayedThrough: cursor, done: 1, total: 1 },
        ]);
        expect(cursorMsOf(saved[1])).toBeGreaterThan(cursorMsOf(saved[0]));
        // Both sessions in the first pass; only the recent one is past its cursor for the second.
        expect(report).toEqual({
          ...origin,
          kind: "fold",
          aggregatesReplayed: 3,
          totalEvents: 3,
          replayedThrough: expect.any(String),
        });
        expect(cursorMsOf(report)).toBeGreaterThanOrEqual(cursorMsOf(saved[1]));
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the session repricing step resumes from a previous run's report", () => {
    /** @scenario "Running the refold twice leaves the same cost" */
    it("replays only what arrived after that run's cursor and leaves the session's cost", async () => {
      const { runtime, stepOf } = await bootWorker({
        log: [claudeCodeCall, recentClaudeCodeCall()],
      });
      const codingAgent = runtime.service(CodingAgentApi);
      const lookup = { projectId: PROJECT, sessionId: SESSION_ID };

      try {
        const first = await runStep({ step: stepOf(SESSION_STEP_ID) });
        const resumed = await runStep({
          step: stepOf(SESSION_STEP_ID),
          resumeFrom: first.report ?? null,
        });

        expect(resumed.saved[0]).toMatchObject({
          replayedThrough: first.report?.replayedThrough,
          replayedSince: FROM_START,
        });
        // The recent session once per pass; the older session is behind the cursor.
        expect(resumed.report).toMatchObject({
          lane: SESSION_LANE,
          aggregatesReplayed: 2,
          totalEvents: 2,
          replayedSince: FROM_START,
        });
        expect(cursorMsOf(resumed.report)).toBeGreaterThanOrEqual(cursorMsOf(first.report));
        const stored = await codingAgent.findBySessionId(lookup);
        expect(stored?.costUsd).toBeCloseTo(LONG_CONTEXT_COST_USD, 8);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the session repricing step runs as a dry run", () => {
    /** @scenario "A dry run of the refold saves nothing" */
    it("saves no checkpoint, stores no session and reports the start as its cursor", async () => {
      const { runtime, stepOf } = await bootWorker({
        log: [claudeCodeCall, recentClaudeCodeCall()],
      });
      const codingAgent = runtime.service(CodingAgentApi);

      try {
        const { report, saved } = await runStep({ step: stepOf(SESSION_STEP_ID), dryRun: true });

        expect(saved).toEqual([]);
        expect(report).toMatchObject({ lane: SESSION_LANE, replayedThrough: FROM_START });
        for (const sessionId of [SESSION_ID, RECENT_SESSION_ID]) {
          await expect(
            codingAgent.findBySessionId({ projectId: PROJECT, sessionId }),
          ).resolves.toBeNull();
        }
      } finally {
        await runtime.stop();
      }
    });
  });
  describe("when the upgrade runs the session repricing step over a Claude Code call", () => {
    /** @scenario "The upgrade's refold stores a long Haiku call's session at its long-context cost" */
    it("stores the session at the long-context cost, and a second run leaves it", async () => {
      const { runtime, stepOf } = await bootWorker({ log: [claudeCodeCall] });
      const codingAgent = runtime.service(CodingAgentApi);
      const lookup = { projectId: PROJECT, sessionId: SESSION_ID };

      try {
        await expect(codingAgent.findBySessionId(lookup)).resolves.toBeNull();

        const { report: first } = await runStep({ step: stepOf(SESSION_STEP_ID) });
        const stored = await codingAgent.findBySessionId(lookup);
        // A full second pass from the start, not a resume: it refolds the same event again.
        const { report: second } = await runStep({ step: stepOf(SESSION_STEP_ID) });
        const again = await codingAgent.findBySessionId(lookup);

        expect(first).toMatchObject({ aggregatesReplayed: 1, totalEvents: 1 });
        expect(second).toMatchObject({ aggregatesReplayed: 1, totalEvents: 1 });
        expect(stored?.costUsd).toBeCloseTo(LONG_CONTEXT_COST_USD, 8);
        expect(again?.costUsd).toBeCloseTo(LONG_CONTEXT_COST_USD, 8);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the upgrade runs the call repricing step over a pi call", () => {
    /** @scenario "The upgrade's refold stores a long call's per-call row at its long-context cost" */
    it("stores the call's one row at the long-context cost, and a second run leaves it", async () => {
      const { runtime, stepOf } = await bootWorker({ log: [piCall] });
      const modelCalls = async () =>
        (
          await runtime.service(CodingAgentApi).getSessionEvents({
            projectId: PROJECT,
            sessionId: SESSION_ID,
            kinds: ["model_call"],
            occurredAt: { fromMs: STARTED_MS - 60_000, toMs: STARTED_MS + 60_000 },
            limit: 50,
          })
        ).events.map(({ costUsd }) => costUsd);

      try {
        const { report: first } = await runStep({ step: stepOf(CALLS_STEP_ID) });
        const stored = await modelCalls();
        // A full second pass from the start, not a resume: it refolds the same event again.
        const { report: second } = await runStep({ step: stepOf(CALLS_STEP_ID) });
        const again = await modelCalls();

        expect(first).toMatchObject({ aggregatesReplayed: 1, totalEvents: 1 });
        expect(second).toMatchObject({ aggregatesReplayed: 1, totalEvents: 1 });
        expect(stored).toHaveLength(1);
        expect(stored[0]).toBeCloseTo(FIVE_MINUTE_WRITES_COST_USD, 8);
        expect(again).toEqual(stored);
      } finally {
        await runtime.stop();
      }
    });
  });
});
