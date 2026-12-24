/**
 * Claude Code sessions as the capture hook reports them, folded and stored in
 * real ClickHouse, then listed: a run a tool started for its own job stays off
 * the list, and a placeholder name an older hook posted gives way to a title.
 * @see specs/coding-agent/sessions-screen.feature
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import {
  readyIdIndexedClientDouble,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import {
  LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
  type LogFactsContributedEvent,
} from "@langwatch/coding-agent-contract";
import { createTenantId } from "@langwatch/eventing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TestModelProviderService } from "../../__tests__/fixtures/coding-agent-processing.fixture.ts";
import { ClaudeAnswersTraceCanonicalisation } from "../../__tests__/fixtures/trace-canonicalisation.fixture.ts";
import {
  CodingAgentSessionFoldProjection,
  type CodingAgentSessionState,
} from "../../eventing/coding-agent-session.projection.ts";
import type { CodingAgentClock } from "../../services/coding-agent-clock.service.ts";
import { CodingAgentProjectionPersistenceService } from "../../services/coding-agent-projection-persistence.service.ts";
import { EventingCodingAgentSessionStoreService } from "../../services/coding-agent-session-store.service.ts";
import {
  createTestClickHouseClient,
  testClickHouseUrl,
} from "../clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { CODING_AGENT_ID_INDEXES } from "../clickhouse/clickhouse.coding-agent-id-indexes.database.ts";
import { ClickHouseCodingAgentRepositories } from "../clickhouse/clickhouse.coding-agent.repositories.ts";
import type { CodingAgentProjectionRepositories } from "../coding-agent.repositories.ts";

const clickHouseUrl = testClickHouseUrl();
const baseMs = Date.now() - 60_000;
const tenantId = `${randomUUID()}-claude-helpers`;
const MAIN = "faf7745f-b622-48cd-8e1b-103ab7946c6a";
const HELPER = "59d6e588-5d22-43e9-b03e-7e519c898aaf";

class FixedClock implements CodingAgentClock {
  nowMs(): number {
    return baseMs + 60_000;
  }
}

let ch: ClickHouseClient;
let repositories: CodingAgentProjectionRepositories;
let sessionStore: EventingCodingAgentSessionStoreService;
let projection: CodingAgentSessionFoldProjection;

beforeAll(async () => {
  if (clickHouseUrl === null) return;
  ch = createTestClickHouseClient(clickHouseUrl);
  const vendor = vendorQueryClient({ vendor: ch, indexes: CODING_AGENT_ID_INDEXES });
  repositories = ClickHouseCodingAgentRepositories.create({
    clickhouse: await readyIdIndexedClientDouble({
      indexes: CODING_AGENT_ID_INDEXES,
      driver: {
        execute: async (request) => vendor.query(request),
        insert: async (request) => vendor.insert(request),
      },
    }),
    defaultRetentionDays: 30,
    clock: new FixedClock(),
  });
  // The store the processing pipeline folds sessions into, writing to real ClickHouse.
  sessionStore = EventingCodingAgentSessionStoreService.create({
    persistence: CodingAgentProjectionPersistenceService.create(repositories),
    defaultRetentionDays: () => 30,
  });
  projection = CodingAgentSessionFoldProjection.create({
    store: sessionStore,
    traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
    modelProviders: new TestModelProviderService(() => 0),
  });
});

afterAll(async () => {
  if (clickHouseUrl === null) return;
  for (const table of ["coding_agent_sessions", "coding_agent_sessions_id_index"]) {
    await ch.exec({
      query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
      query_params: { tenantId },
    });
  }
  await ch.close();
});

function logRecord({
  sessionId,
  facts,
  offsetMs,
}: {
  sessionId: string;
  facts: Record<string, string>;
  offsetMs: number;
}): LogFactsContributedEvent {
  const timeMs = baseMs + offsetMs;
  return {
    id: `evt-${sessionId}-${offsetMs}`,
    aggregateId: sessionId,
    aggregateType: "coding_agent_session",
    createdAt: timeMs,
    occurredAt: timeMs,
    version: "2025-01-01",
    tenantId: createTenantId(tenantId),
    type: LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
    data: {
      tenantId,
      sessionId,
      sessionKeySource: "provider",
      agent: "claude_code",
      occurredAt: timeMs,
      recordId: `rec-${sessionId}-${offsetMs}`,
      traceId: null,
      spanId: null,
      timeUnixMs: timeMs,
      severityNumber: 9,
      providerKind: "claude_code",
      scopeName:
        facts["event.name"] === "langwatch.session_context"
          ? "langwatch.coding_agent.hook"
          : "com.anthropic.claude_code.events",
      facts,
    },
  };
}

const contextRecord = (extra: Record<string, string>) => ({
  "event.name": "langwatch.session_context",
  "coding_agent.name": "claude_code",
  "vcs.repository.host": "github.com",
  "vcs.repository.owner": "acme",
  "vcs.repository.name": "widgets",
  "vcs.ref.head.name": "main",
  ...extra,
});

const promptRecord = (text: string) => ({
  "event.name": "claude_code.user_prompt",
  "langwatch.session.title_fallback": text,
  prompt_length: String(text.length),
});

function fold(events: LogFactsContributedEvent[]): CodingAgentSessionState {
  let state = projection.init();
  for (const event of events) {
    state = projection.handleCodingAgentSessionLogFactsContributed(event, state);
  }
  return state;
}

async function store(sessionId: string, state: CodingAgentSessionState): Promise<void> {
  await sessionStore.store(state, { aggregateId: sessionId, tenantId: createTenantId(tenantId) });
}

describe.skipIf(clickHouseUrl === null)("Claude Code helper runs and placeholder names", () => {
  /**
   * @scenario "A claude run a tool started for its own job stays off the list"
   * @scenario "A placeholder name an older hook posted is taken back"
   */
  it("lists the real session under its prompt title and leaves the helper run out", async () => {
    const main = fold([
      // What an older hook posted: claude's made-up placeholder as the name.
      logRecord({
        sessionId: MAIN,
        facts: contextRecord({ "langwatch.session.name": "widgets-81" }),
        offsetMs: 0,
      }),
      logRecord({
        sessionId: MAIN,
        facts: promptRecord("Find why the find bar loses focus"),
        offsetMs: 1_000,
      }),
      // The fixed hook names the placeholder and the first typed prompt.
      logRecord({
        sessionId: MAIN,
        facts: contextRecord({
          "langwatch.session.placeholder_name": "widgets-81",
          "langwatch.session.title": "Find why the find bar loses focus",
        }),
        offsetMs: 2_000,
      }),
    ]);
    const helper = fold([
      logRecord({
        sessionId: HELPER,
        facts: contextRecord({
          "langwatch.session.auxiliary": "true",
          parent_session_id: MAIN,
        }),
        offsetMs: 3_000,
      }),
      logRecord({
        sessionId: HELPER,
        facts: promptRecord("Summarise this conversation in one line"),
        offsetMs: 4_000,
      }),
    ]);

    await store(MAIN, main);
    await store(HELPER, helper);

    const rows = await repositories.sessions.findManyRecent({
      tenantId,
      fromMs: baseMs - 60_000,
      toMs: baseMs + 120_000,
      limit: 50,
    });

    expect(rows.map((row) => row.sessionId)).toEqual([MAIN]);
    expect(rows[0]?.title).toBe("Find why the find bar loses focus");
  });
});
