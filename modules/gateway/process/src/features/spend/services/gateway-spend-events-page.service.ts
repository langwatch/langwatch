/**
 * The Billing events screen's page of a project's spend events, kept to what its reader may see:
 * rows through another member's personal key, and their names, are left out. A project whose
 * organization is not found is refused, never listed unfiltered (gateway-budget-service.feature).
 */
import {
  GatewayOrganizationNotFoundError,
  type GatewayBudgetReader,
  type GatewaySpendEventPage,
  type GatewaySpendEventsPageQuery,
} from "@langwatch/gateway-contract";
import { toDate } from "@langwatch/time";

import type { GatewayHiddenPersonalUsageService } from "../../budget/services/gateway-hidden-personal-usage.service.ts";
import type { GatewaySpendEventsService } from "./gateway-spend-events.service.ts";

type Dependencies = Readonly<{
  /** Absent on a deployment without a ClickHouse spend source. */
  events: Pick<GatewaySpendEventsService, "getSpendEventsPage"> | undefined;
  organizationOf: (projectId: string) => Promise<string | null>;
  keyNames: (input: {
    organizationId: string;
    virtualKeyIds: readonly string[];
  }) => Promise<readonly { id: string; name: string }[]>;
  hiddenUsage: Pick<GatewayHiddenPersonalUsageService, "getHiddenKeys">;
}>;

/** A page of spend events, read for `reader`. */
type SpendEventsPageRead = GatewaySpendEventsPageQuery & { reader: GatewayBudgetReader };

export class GatewaySpendEventsPageService {
  static create(dependencies: Dependencies): GatewaySpendEventsPageService {
    return new GatewaySpendEventsPageService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /**
   * A page of the project's events with each key's display name, less the keys the reader's
   * organization hides from them; read with the exclusion, so the page still fills to its limit.
   * @throws {GatewayOrganizationNotFoundError} when the project's organization is not found, so
   *   nothing is read unfiltered.
   */
  async listPage({ reader, ...input }: SpendEventsPageRead): Promise<GatewaySpendEventPage> {
    const { events, organizationOf, keyNames, hiddenUsage } = this.dependencies;
    // No ClickHouse spend source: an empty page that says so, never a confident zero.
    if (!events) {
      return { rows: [], nextCursor: null, virtualKeyNames: {}, clickHouseDisabled: true };
    }

    const organizationId = await organizationOf(input.projectId);
    if (!organizationId) throw new GatewayOrganizationNotFoundError();
    const hidden = await hiddenUsage.getHiddenKeys({ organizationId, reader });
    const { rows, nextCursor } = await events.getSpendEventsPage({
      tenantId: input.projectId,
      fromMs: input.fromMs,
      toMs: input.toMs,
      filters: input.filters ?? {},
      cursor: input.cursor,
      limit: input.limit ?? 50,
      excludingVirtualKeyIds: hidden,
    });

    const keyIds = [...new Set(rows.map((row) => row.virtualKeyId))].filter((id) => id.length > 0);
    const names =
      keyIds.length > 0 ? await keyNames({ organizationId, virtualKeyIds: keyIds }) : [];

    // The wire still carries a Date on this row, so the ledger's instant becomes one here.
    return {
      rows: rows.map((row) => ({ ...row, occurredAt: toDate(row.occurredAt) })),
      nextCursor,
      virtualKeyNames: Object.fromEntries(names.map((key) => [key.id, key.name])),
      clickHouseDisabled: false,
    };
  }
}
