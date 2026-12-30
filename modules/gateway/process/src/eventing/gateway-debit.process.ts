import type { ProcessManagerApplier } from "@langwatch/eventing";
import { z } from "zod";

import type { GatewaySpendDebitService } from "../features/spend/services/gateway-spend-debit.service.ts";
import {
  attributionOfOutcome,
  type DebitAttribution,
  debitOfOutcome,
  hasAttribution,
  isDebitedOutcome,
  type SpendOutcome,
} from "../rules/gateway-debit.rules.ts";
import {
  type WriteGatewayDebitsPayload,
  writeGatewayDebitsSchema,
} from "./gateway-debit.intent.ts";
import type { AdmitSpendCommandData } from "./gateway-spend-commands.process.ts";
import {
  gatewaySpendAdmittedEventSchema,
  gatewaySpendConfirmedEventSchema,
  gatewaySpendFailedEventSchema,
  type GatewaySpendProcessingEvent,
} from "./gateway-spend.intent.ts";

/** The registered process name. Instance, inbox and outbox rows key on it. */
export const GATEWAY_DEBITS_PROCESS_NAME = "gatewayDebits" as const;

export const gatewayDebitsStateSchema = z.object({
  endUserId: z.string(),
  virtualKeyId: z.string(),
  organizationId: z.string(),
  teamId: z.string(),
  principalUserId: z.string(),
  admitted: z.boolean(),
  pendingOutcome: writeGatewayDebitsSchema.nullable(),
});
type GatewayDebitsState = z.infer<typeof gatewayDebitsStateSchema>;

type OutcomeContext<Intent> = {
  projectId: string;
  intent: (name: "writeDebits", key: string, payload: WriteGatewayDebitsPayload) => Intent;
};

const INITIAL_STATE: GatewayDebitsState = {
  endUserId: "",
  virtualKeyId: "",
  organizationId: "",
  teamId: "",
  principalUserId: "",
  admitted: false,
  pendingOutcome: null,
};

/**
 * One instance per gateway request: admission says who the request belongs
 * to, the outcome says what it cost, and the pair becomes one debit intent.
 * Transient, so an instance leaves no state once its request has debited.
 */
export class GatewayDebitProcess {
  private constructor(private readonly debits: Pick<GatewaySpendDebitService, "write">) {}

  static create({
    debits,
  }: {
    debits: Pick<GatewaySpendDebitService, "write">;
  }): GatewayDebitProcess {
    return new GatewayDebitProcess(debits);
  }

  processManager(): ProcessManagerApplier<GatewaySpendProcessingEvent> {
    return (process) =>
      process
        .state(gatewayDebitsStateSchema, INITIAL_STATE)
        .intent("writeDebits", writeGatewayDebitsSchema, (payload) => this.debits.write(payload))
        .on(gatewaySpendAdmittedEventSchema, (state, data, context) =>
          this.onAdmission(state, context, data),
        )
        .on(gatewaySpendConfirmedEventSchema, (state, data, context) =>
          this.onOutcome(state, context, { status: "confirmed", data }),
        )
        .on(gatewaySpendFailedEventSchema, (state, data, context) =>
          this.onOutcome(state, context, { status: "failed", data }),
        )
        .transient()
        .outbox({
          maxAttempts: 8,
          concurrency: 4,
          batchSize: 8,
          leaseDurationMs: 120_000,
        });
  }

  private attributionFromState(state: GatewayDebitsState): DebitAttribution {
    return {
      organization_id: state.organizationId,
      team_id: state.teamId,
      virtual_key_id: state.virtualKeyId,
      principal_user_id: state.principalUserId,
      end_user_id: state.endUserId,
    };
  }

  private onAdmission<Intent>(
    state: GatewayDebitsState,
    context: OutcomeContext<Intent>,
    admitted: AdmitSpendCommandData,
  ): { state: GatewayDebitsState; intents?: Intent[] } {
    const stashed = state.pendingOutcome;
    const attributed: DebitAttribution = {
      organization_id: admitted.organization_id,
      team_id: admitted.team_id,
      virtual_key_id: admitted.virtual_key_id,
      principal_user_id: admitted.principal_user_id,
      end_user_id: admitted.end_user_id,
    };
    // An admission names a key, and a key's request charges no evaluation's day.
    const debit = stashed && { ...stashed, ...attributed, online_evaluation_id: "" };
    const release = debit ? [context.intent("writeDebits", "debits:late", debit)] : undefined;
    if (admitted.outcome_carries_attribution) {
      return stashed ? { state: { ...state, pendingOutcome: null }, intents: release } : { state };
    }
    const next = {
      ...state,
      endUserId: attributed.end_user_id,
      virtualKeyId: attributed.virtual_key_id,
      organizationId: attributed.organization_id,
      teamId: attributed.team_id,
      principalUserId: attributed.principal_user_id,
      admitted: true,
      pendingOutcome: null,
    };
    return stashed ? { state: next, intents: release } : { state: next };
  }

  private onOutcome<Intent>(
    state: GatewayDebitsState,
    context: OutcomeContext<Intent>,
    outcome: SpendOutcome,
  ): { state: GatewayDebitsState; intents?: Intent[] } {
    if (!isDebitedOutcome(outcome)) return { state };
    const { projectId } = context;
    const key = `debits:${outcome.status}`;
    if (hasAttribution(outcome)) {
      return {
        state,
        intents: [
          context.intent(
            "writeDebits",
            key,
            debitOfOutcome({ attribution: attributionOfOutcome(outcome), projectId, outcome }),
          ),
        ],
      };
    }
    const payload = debitOfOutcome({
      attribution: this.attributionFromState(state),
      projectId,
      outcome,
    });
    return state.admitted
      ? { state, intents: [context.intent("writeDebits", key, payload)] }
      : { state: { ...state, pendingOutcome: payload } };
  }
}
