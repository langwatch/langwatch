/**
 * Spend recorded after its trace was deleted forever (ADR-217 §9), through the built spend
 * pipeline over an in-memory event log, with the budget ledger's own debit writer.
 * @see modules/trace/specs/trace-removal.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { MemoryEventing } from "@langwatch/eventing/testing";
import type { GatewayResolvedBudget } from "@langwatch/gateway-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import {
  failSpendCommandDataSchema,
  GATEWAY_SPEND_AGGREGATE_TYPE,
  settleSpendCommandDataSchema,
} from "../../eventing/gateway-spend-commands.process.ts";
import {
  ConfirmSpendCommand,
  gatewaySpendConfirmedEventSchema,
} from "../../eventing/gateway-spend.intent.ts";
import { EventingGatewaySpendAdapter } from "../../eventing/gateway-spend.pipeline.ts";
import { GatewayBudgetChangeDedupeService } from "../../features/budget/services/gateway-budget-change-dedupe.service.ts";
import { GatewayRealtimeSessionMeteringService } from "../../features/realtime-session/services/gateway-realtime-session-metering.service.ts";
import {
  GatewayRealtimeSessionService,
  type GatewayRealtimeSessionCollaborators,
} from "../../features/realtime-session/services/gateway-realtime-session.service.ts";
import { GatewayErasedSpendService } from "../../features/spend/services/gateway-erased-spend.service.ts";
import { GatewaySpendDebitService } from "../../features/spend/services/gateway-spend-debit.service.ts";
import { ModelCatalogGatewaySpendRatingService } from "../../features/spend/services/model-catalog-gateway-spend-rating.service.ts";
import { MemoryGatewayBudgetSpendRepository } from "../../repositories/memory/memory.gateway-budget-spend.repository.ts";
import { MemoryGatewayRealtimeSessionRepository } from "../../repositories/memory/memory.gateway-realtime-session.repository.ts";
import { MemoryGatewaySpendEventsRepository } from "../../repositories/memory/memory.gateway-spend-events.repository.ts";
import { attributionOfOutcome, debitOfOutcome } from "../../rules/gateway-debit.rules.ts";
import { realtimeReportSpendRecordId } from "../../rules/gateway-realtime-session-metering.rules.ts";
import {
  admission,
  confirmation,
  REQUEST_COST_NANO_USD,
} from "./support/gateway-spend-request.fixture.ts";

const PROJECT = "project-1";
const PERSON = "person-1";
const AT = Date.UTC(2026, 11, 2, 12);
const late = {
  tenantId: PROJECT,
  requestId: "request-1",
  traceId: "trace-erased",
  endUserId: PERSON,
  at: AT,
};
const kept = { ...late, requestId: "request-2", traceId: "trace-kept" };

function budget({ id, bucket }: { id: string; bucket: string }): GatewayResolvedBudget {
  const at = Temporal.Instant.fromEpochMilliseconds(AT);
  return {
    budget: {
      id,
      organizationId: "org-1",
      scopeType: "PROJECT",
      scopeId: bucket,
      providerKey: null,
      name: id,
      description: null,
      window: "TOTAL",
      limitUsd: { toString: () => "50", toFixed: () => "50.00" },
      onBreach: "WARN",
      timezone: null,
      externalId: null,
      metadata: null,
      spentUsd: { toString: () => "0", toFixed: () => "0.00" },
      currentPeriodStartedAt: at,
      resetsAt: at,
      lastResetAt: null,
      cycleAnchorAt: null,
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
      createdById: "user-1",
      managedByVirtualKeyId: null,
    },
    bucketScopeId: bucket,
    principalUserId: null,
    groupId: null,
    endUserId: null,
  };
}

/** The ledger's rows as they were written, over the memory ledger that refuses a second one. */
class ReadableLedger {
  readonly ledger = MemoryGatewayBudgetSpendRepository.create();
  readonly written: string[] = [];

  async insertDebitsForBudgets(
    rows: Parameters<MemoryGatewayBudgetSpendRepository["insertDebitsForBudgets"]>[0],
  ): Promise<void> {
    await this.ledger.insertDebitsForBudgets(rows);
    for (const row of rows) {
      const line = `${row.budgetId} ${row.scopeId} ${row.gatewayRequestId} ${row.amountNanoUsd}`;
      if (!this.written.includes(line)) this.written.push(line);
    }
  }
}

function gateway() {
  const erased = new ErasedTraces();
  const ledger = new ReadableLedger();
  const debits = GatewaySpendDebitService.create({
    budgets: {
      resolveApplicableBudgets: async ({ endUserId }) => [
        budget({ id: "project-budget", bucket: PROJECT }),
        ...(endUserId ? [budget({ id: "person-budget", bucket: endUserId })] : []),
      ],
    },
    spend: ledger,
    dedupe: GatewayBudgetChangeDedupeService.create(null),
    changes: { append: async () => ({ revision: 1n }) },
    crossings: { detect: async () => {} },
  });
  const eventing = MemoryEventing.create();
  const rows = MemoryGatewaySpendEventsRepository.create();
  const erasedSpend = GatewayErasedSpendService.create({ traces: erased.api, debits });
  const pipeline = eventing.runtime.register(
    EventingGatewaySpendAdapter.create({ spendEvents: rows, erasedSpend }).buildProcessing(),
  );
  const events = (requestId: string) =>
    eventing.eventsOf({
      tenantId: PROJECT,
      aggregateType: GATEWAY_SPEND_AGGREGATE_TYPE,
      aggregateId: requestId,
    });
  return {
    commands: pipeline.commands,
    erasedSpend,
    pipeline,
    ledger,
    events,
    deleteTrace: () => erased.deleteForever({ projectId: PROJECT, traceId: "trace-erased" }),
    stored: () =>
      rows
        .latestRows()
        .map(
          (row) =>
            `${row.gatewayRequestId} ${row.traceId} ${row.status} ${row.costNanoUsd} ` +
            `[${row.endUserId}] [${row.metadata}] [${row.labels.join()}]`,
        )
        .toSorted(),
    /** What the debit process writes from a confirmation's stored event. */
    debitStoredConfirmation: async (requestId: string) => {
      for (const event of await events(requestId)) {
        const confirmed = gatewaySpendConfirmedEventSchema.safeParse(event);
        if (!confirmed.success) continue;
        const outcome = { status: "confirmed" as const, data: confirmed.data.data };
        const attribution = attributionOfOutcome(outcome);
        await debits.write(debitOfOutcome({ attribution, projectId: PROJECT, outcome }));
      }
    },
  };
}

const CALL = "call-1";

/** A voice call of the erased trace, open since the mint and metered by its client. */
async function voiceCall({ commands, erasedSpend, deleteTrace }: ReturnType<typeof gateway>) {
  const sessions = MemoryGatewayRealtimeSessionRepository.create();
  const collaborators: GatewayRealtimeSessionCollaborators = {
    sessions,
    spendRating: ModelCatalogGatewaySpendRatingService.create(),
    spendConfirmation: {
      confirmSpend: async (data) => {
        await commands.confirmSpend?.send(data);
      },
    },
    erasedSpend,
    spanIngestion: { ingestNormalizedSpan: async () => {} },
  };
  await GatewayRealtimeSessionService.create().reserveRealtimeSession({
    sessionId: CALL,
    projectId: PROJECT,
    organizationId: "org-1",
    virtualKeyId: "vk-1",
    modelProviderId: "provider-1",
    vendor: "openai",
    model: "openai/gpt-realtime-1.5",
    traceId: late.traceId,
    kind: "realtime",
    metering: "client",
    endUserId: PERSON,
    collaborators,
  });
  const metering = GatewayRealtimeSessionMeteringService.create();
  return {
    /** One usage report: keyed while the call runs, the call's total when it has no key. */
    report: (input: { reportKey?: string; audioTokens: number }) =>
      metering.reportRealtimeSessionUsage({
        sessionId: CALL,
        projectId: PROJECT,
        virtualKeyId: "vk-1",
        usage: { output_audio_tokens: input.audioTokens },
        ...(input.reportKey ? { reportKey: input.reportKey } : {}),
        collaborators,
      }),
    erase: async () => {
      deleteTrace();
      await sessions.eraseTraces({ projectId: PROJECT, traceIds: [late.traceId] });
    },
  };
}

const callerOf = (endUserId: string) =>
  `[${endUserId}] [${JSON.stringify({ user: endUserId })}] [customer:${endUserId}]`;

describe("GatewayErasedSpendService", () => {
  describe("given a trace deleted forever while one of its requests was still running", () => {
    /** @scenario A request that ends after its trace was deleted keeps its cost and not its end user */
    it("stores the cost and no end user, metadata or label, in the row or in any event", async () => {
      const { commands, deleteTrace, stored, events } = gateway();
      deleteTrace();

      for (const request of [late, kept]) {
        await commands.admitSpend?.send(admission(request));
        await commands.confirmSpend?.send(confirmation(request));
      }

      expect(stored()).toEqual([
        `request-1 trace-erased confirmed ${REQUEST_COST_NANO_USD} [] [] []`,
        `request-2 trace-kept confirmed ${REQUEST_COST_NANO_USD} ${callerOf(PERSON)}`,
      ]);
      expect(await events("request-1")).toHaveLength(2);
      expect(JSON.stringify(await events("request-1"))).not.toContain(PERSON);
      expect(JSON.stringify(await events("request-2"))).toContain(PERSON);
    });

    it.each([
      ["failed", "failSpend", failSpendCommandDataSchema, { error: { type: "provider_error" } }],
      ["settled", "settleSpend", settleSpendCommandDataSchema, { reason: "deadline" }],
    ] as const)("stores none of them on a %s request", async (status, name, schema, own) => {
      const { commands, deleteTrace, stored, events } = gateway();
      deleteTrace();

      await commands[name]?.send(schema.parse({ ...confirmation(late), ...own }));

      expect(stored()).toEqual([expect.stringMatching(`^request-1 trace-erased ${status} `)]);
      expect(stored()[0]).toMatch(/ \[] \[] \[]$/);
      expect(JSON.stringify(await events("request-1"))).not.toContain(PERSON);
    });

    /** @scenario A late request still counts once against its end user's own budget */
    it("debits the person's budget and the project's once each", async () => {
      const { commands, deleteTrace, ledger, debitStoredConfirmation } = gateway();
      deleteTrace();

      await commands.confirmSpend?.send(confirmation(late));
      await commands.confirmSpend?.send(confirmation(late));
      await debitStoredConfirmation("request-1");

      expect(ledger.written).toEqual([
        `project-budget ${PROJECT} request-1 ${REQUEST_COST_NANO_USD}`,
        `person-budget ${PERSON} request-1 ${REQUEST_COST_NANO_USD}`,
      ]);
    });
  });

  describe("given a voice call still open when its trace was deleted forever", () => {
    /** @scenario A voice call that settles after its trace was deleted names no end user */
    it("stores its amounts without the end user and debits the person's budget once", async () => {
      const spend = gateway();
      const { report, erase } = await voiceCall(spend);
      const recordOf = (reportKey: string) =>
        realtimeReportSpendRecordId({ sessionId: CALL, reportKey });

      await report({ reportKey: "before", audioTokens: 1_000 });
      await erase();
      const during = await report({ reportKey: "after", audioTokens: 2_000 });
      const settled = await report({ audioTokens: 6_000 });
      for (const id of [recordOf("after"), CALL]) await spend.debitStoredConfirmation(id);

      expect(JSON.stringify(await spend.events(recordOf("before")))).toContain(PERSON);
      const costs = new Map([
        [recordOf("after"), during],
        [CALL, settled],
      ]);
      for (const [id, receipt] of costs) {
        if (receipt === "not_found") throw new Error(`${id} was not metered`);
        expect(receipt.costNanoUsd).toBeGreaterThan(0);
        const events = await spend.events(id);
        expect(events).toEqual([
          expect.objectContaining({
            data: expect.objectContaining({
              cost_nano_usd: receipt.costNanoUsd,
              trace_id: "",
              end_user_id: "",
              labels: [],
              metadata: "",
            }),
          }),
        ]);
        expect(JSON.stringify(events)).not.toContain(PERSON);
        expect(spend.ledger.written.filter((line) => line.includes(` ${id} `))).toEqual([
          `project-budget ${PROJECT} ${id} ${receipt.costNanoUsd}`,
          `person-budget ${PERSON} ${id} ${receipt.costNanoUsd}`,
        ]);
      }
    });
  });

  describe("given a request recorded before the deletion whose row was still to be written", () => {
    /** @scenario Spend still queued when its trace was deleted is stored without its end user */
    it("stores the row with its cost and without the end user, metadata and labels", async () => {
      const { pipeline, deleteTrace, stored } = gateway();
      const tenantId = createTenantId(PROJECT);
      const recorded = await new ConfirmSpendCommand().handle({
        tenantId,
        aggregateId: late.requestId,
        type: ConfirmSpendCommand.schema.type,
        data: confirmation(late),
      });
      expect(JSON.stringify(recorded)).toContain(PERSON);
      deleteTrace();

      await pipeline.service.storeEvents(recorded, { tenantId });

      expect(stored()).toEqual([
        `request-1 trace-erased confirmed ${REQUEST_COST_NANO_USD} [] [] []`,
      ]);
    });
  });
});
