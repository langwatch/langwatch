import type {
  ArchiveGatewayGuardrailInput,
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
  abstract findById(input: {
    id: string;
    projectId: string;
  }): Promise<GatewayGuardrailResource | null>;
  abstract create(input: GatewayGuardrailCreateRow): Promise<GatewayGuardrailResource>;
  /** @throws GatewayGuardrailChangedError when the live row is not the one read at `readAt`. */
  abstract update(
    input: GatewayGuardrailUpdateRow,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<GatewayGuardrailResource>;
  /**
   * Keeps the yes to the price and leaves the version of the row as it was, so an edit that is
   * open goes on.
   * @throws GatewayGuardrailChangedError when the live row is not the one read at `readAt`.
   */
  abstract confirmPiiPrice(
    input: { id: string; projectId: string; readAt: Instant; confirmedAt: Instant },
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
  Pick<GatewayGuardrailResource, "evaluatorLabel" | "variables" | "usesMonitor"> & {
    piiPriceConfirmedAt?: Instant | null;
  };

/** An edit, and the yes to the price it gives or takes away. */
export type GatewayGuardrailChange = UpdateGatewayGuardrailInput & {
  piiPriceConfirmedAt?: Instant | null;
};

/** An edit, with the `updatedAt` of the row it was checked against. */
export type GatewayGuardrailUpdateRow = GatewayGuardrailChange & { readAt: Instant };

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
