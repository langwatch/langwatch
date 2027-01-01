import type {
  ArchiveGatewayGuardrailInput,
  GatewayAttachedGuardrail,
  GatewayGuardrailDirection,
  CreateGatewayGuardrailInput,
  GatewayGuardrailResource,
  GatewayGuardrailBundleEntry,
  GatewayGuardrailVariables,
  UpdateGatewayGuardrailInput,
} from "@langwatch/gateway-contract";
import type { Instant } from "@langwatch/time";

import type { GatewayPersistenceTransaction } from "./gateway-transaction.repository.ts";

export abstract class GatewayGuardrailRepository {
  abstract findAll(projectId: string): Promise<GatewayGuardrailResource[]>;
  abstract findBundleEntries(projectId: string): Promise<GatewayGuardrailBundleEntry[]>;
  /** Live guardrails on the evaluators that a working key tracing to their project attaches. */
  abstract findAttached(input: {
    evaluatorIds: readonly string[];
    now: Instant;
  }): Promise<GatewayAttachedGuardrail[]>;
  abstract findById(input: {
    id: string;
    projectId: string;
  }): Promise<GatewayGuardrailResource | null>;
  abstract create(
    input: GatewayGuardrailCreateRow,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayGuardrailResource>;
  /**
   * Runs `save`, its check of the evaluator included, while the evaluator cannot change what a
   * guardrail runs. What it writes goes on the transaction it is handed. Never nested: the same
   * evaluator held twice waits for itself.
   */
  abstract holdEvaluator<Result>(input: {
    projectId: string;
    evaluatorId: string;
    save: (transaction: GatewayPersistenceTransaction) => Promise<Result>;
  }): Promise<Result>;
  /** @throws GatewayGuardrailChangedError when the live row is not the one read at `readAt`. */
  abstract update(
    input: GatewayGuardrailUpdateRow,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayGuardrailResource>;
  abstract archive(
    input: ArchiveGatewayGuardrailInput,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<void>;
  /**
   * The live guardrails a data-plane check may run: named by the caller,
   * pointing the stated way, and scoped to the project as well as the id so
   * one project's virtual key cannot name another project's guardrail.
   */
  abstract findRunnableForCheck(input: {
    projectId: string;
    ids: string[];
    direction: GatewayGuardrailDirection;
  }): Promise<GatewayGuardrailCheckRow[]>;
}

/** A new row, with who names its evaluator already decided. */
export type GatewayGuardrailCreateRow = Omit<
  CreateGatewayGuardrailInput,
  "evaluatorLabel" | "variables"
> &
  Pick<GatewayGuardrailResource, "evaluatorLabel" | "variables" | "usesMonitor">;

/** An edit, with the `updatedAt` of the row it was checked against. */
export type GatewayGuardrailUpdateRow = UpdateGatewayGuardrailInput & { readAt: Instant };

/** What running one guardrail needs off its row. */
export type GatewayGuardrailCheckRow = {
  id: string;
  name: string;
  evaluatorId: string;
  evaluatorLabel: string | null;
  variables: GatewayGuardrailVariables | null;
  usesMonitor: boolean;
  failureMode: string;
};
