/**
 * @vitest-environment node
 * A virtual key's LangWatch models call, priced fact to budget row, over memory doubles.
 */
import {
  buildProcessDefinition,
  buildProcessManager,
  type Command,
  createTenantId,
  type JsonValue,
} from "@langwatch/eventing";
import {
  type GatewayBudgetResolutionTarget,
  type GatewayResolvedBudget,
  GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
} from "@langwatch/gateway-contract";
import { instantEvalJudgeSpendPricedEventDataSchema } from "@langwatch/instant-eval-judge-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { GatewayBudgetChangeDedupeService } from "../../features/budget/services/gateway-budget-change-dedupe.service.ts";
import type { GatewayBudgetCrossingService } from "../../features/budget/services/gateway-budget-crossing.service.ts";
import { GatewaySpendDebitService } from "../../features/spend/services/gateway-spend-debit.service.ts";
import { GatewayBudgetChangeDedupeRepository } from "../../repositories/gateway-budget-change-dedupe.repository.ts";
import type {
  BudgetDebitRow,
  GatewayBudgetSpendRepository,
} from "../../repositories/gateway-budget-spend.repository.ts";
import type { GatewayChangeEventsRepository } from "../../repositories/gateway-change-event.repository.ts";
import { gatewayPricedSpendOfJudge } from "../../rules/gateway-instant-eval-judge-spend.rules.ts";
import { pricedSpendCommandData } from "../../rules/gateway-spend-command.rules.ts";
import type { GatewayService } from "../../services/gateway.service.ts";
import { writeGatewayDebitsSchema } from "../gateway-debit.intent.ts";
import { GATEWAY_DEBITS_PROCESS_NAME, GatewayDebitProcess } from "../gateway-debit.process.ts";
import {
  CONFIRM_SPEND_COMMAND_TYPE,
  type ConfirmSpendCommandData,
  confirmSpendCommandDataSchema,
} from "../gateway-spend-commands.process.ts";
import { ConfirmSpendCommand, gatewaySpendConfirmedEventSchema } from "../gateway-spend.intent.ts";

const epoch = Temporal.Instant.fromEpochMilliseconds(0);

const keyBudget: GatewayResolvedBudget = {
  budget: {
    id: "budget-vk",
    organizationId: "org-1",
    scopeType: "VIRTUAL_KEY",
    scopeId: "vk-customer",
    providerKey: null,
    name: "key budget",
    description: null,
    window: "MONTH",
    limitUsd: { toString: () => "1", toFixed: () => "1.00" },
    onBreach: "BLOCK",
    timezone: null,
    externalId: null,
    metadata: null,
    spentUsd: { toString: () => "0", toFixed: () => "0.00" },
    currentPeriodStartedAt: epoch,
    resetsAt: epoch,
    lastResetAt: null,
    cycleAnchorAt: null,
    archivedAt: null,
    createdAt: epoch,
    updatedAt: epoch,
    createdById: "usr-1",
    managedByVirtualKeyId: null,
  },
  bucketScopeId: "vk-customer",
  principalUserId: null,
  groupId: null,
  endUserId: null,
};

class KeyBudgets implements Pick<GatewayService, "resolveApplicableBudgets"> {
  readonly asked: GatewayBudgetResolutionTarget[] = [];

  async resolveApplicableBudgets(
    target: GatewayBudgetResolutionTarget,
  ): Promise<GatewayResolvedBudget[]> {
    this.asked.push(target);
    return target.virtualKeyId === "vk-customer" ? [keyBudget] : [];
  }
}

class RecordingLedger implements Pick<GatewayBudgetSpendRepository, "insertDebitsForBudgets"> {
  readonly rows: BudgetDebitRow[] = [];

  async insertDebitsForBudgets(rows: BudgetDebitRow[]): Promise<void> {
    this.rows.push(...rows);
  }
}

class NoCrossings implements Pick<GatewayBudgetCrossingService, "detect"> {
  async detect(): Promise<void> {}
}

class NoChanges implements Pick<GatewayChangeEventsRepository, "append"> {
  async append(): Promise<{ revision: bigint }> {
    return { revision: 1n };
  }
}

class OpenWindows extends GatewayBudgetChangeDedupeRepository {
  async claimWindow(): Promise<boolean> {
    return true;
  }
}

describe("a virtual key's LangWatch models call", () => {
  /** @scenario "The key's budget rises by the call's price" */
  it("debits the key's budget by the call's price", async () => {
    const fact = instantEvalJudgeSpendPricedEventDataSchema.parse({
      tenantId: "org-1",
      occurredAt: 1_753_800_000_000,
      organizationId: "org-1",
      projectId: "project-1",
      requestId: "req-vk-1",
      model: "gpt-x",
      rateVersion: "catalog@2026-07-30",
      inputTokens: 100,
      priceNanoUsd: 100_000_000,
      costNanoUsd: 60_000_000,
      billedAs: "model_call",
      virtualKeyId: "vk-customer",
    });
    const data = pricedSpendCommandData(gatewayPricedSpendOfJudge({ fact, teamId: "team-1" }));
    const command: Command<ConfirmSpendCommandData> = {
      tenantId: createTenantId("project-1"),
      aggregateId: "req-vk-1",
      type: CONFIRM_SPEND_COMMAND_TYPE,
      data: confirmSpendCommandDataSchema.parse(data),
    };
    const [confirmed] = await new ConfirmSpendCommand().handle(command);
    const event = gatewaySpendConfirmedEventSchema.parse(confirmed);

    const budgets = new KeyBudgets();
    const ledger = new RecordingLedger();
    const debits = GatewaySpendDebitService.create({
      budgets,
      spend: ledger,
      dedupe: GatewayBudgetChangeDedupeService.create(new OpenWindows()),
      changes: new NoChanges(),
      crossings: new NoCrossings(),
    });
    const definition = buildProcessDefinition(
      buildProcessManager({
        name: GATEWAY_DEBITS_PROCESS_NAME,
        applier: GatewayDebitProcess.create({ debits }).processManager(),
      }).config,
    );
    const evolved = definition.evolve({
      previousState: definition.initialState,
      ref: {
        processName: GATEWAY_DEBITS_PROCESS_NAME,
        projectId: "project-1",
        processKey: "req-vk-1",
      },
      input: {
        kind: "event",
        now: 1_000,
        event: {
          eventId: "confirmed:1",
          eventType: GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
          occurredAt: event.occurredAt,
          tenantId: "project-1",
          projectId: "project-1",
          processKey: "req-vk-1",
          payload: event.data as JsonValue,
        },
      },
    });
    expect(evolved.intents).toHaveLength(1);

    await debits.write(writeGatewayDebitsSchema.parse(evolved.intents[0]?.payload));

    expect(budgets.asked).toEqual([expect.objectContaining({ virtualKeyId: "vk-customer" })]);
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]).toMatchObject({
      budgetId: "budget-vk",
      scope: "VIRTUAL_KEY",
      virtualKeyId: "vk-customer",
      amountNanoUsd: 100_000_000,
    });
  });
});
