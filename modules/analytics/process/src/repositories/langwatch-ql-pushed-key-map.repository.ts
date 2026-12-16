import type { LwqlKeyMapInsertRow } from "./langwatch-ql-provisioning.repository.ts";

/** How many foreign tenants one page of the foreign read returns. */
export const LWQL_FOREIGN_TENANT_PAGE_SIZE = 1_000;

/** The server holds far more rows for the organisation's tenants than a healthy map does. */
export class LwqlPushedKeyMapReadBackLimitError extends Error {
  constructor(readonly organizationId: string) {
    super(`The pushed key map read-back for organisation ${organizationId} passed its limit`);
    this.name = "LwqlPushedKeyMapReadBackLimitError";
  }
}

/**
 * An organisation's key map on a customer-run ClickHouse, reached as the route admin and never
 * through a routed client. It only ever adds rows: nothing here deletes (ADR-200).
 */
export abstract class LwqlPushedKeyMapRepository {
  /**
   * Adds rows as one synchronous block under a token fresh to this call, so a row the customer
   * deleted is not deduplicated away. An empty list writes nothing.
   */
  abstract insertRows(input: {
    rows: readonly LwqlKeyMapInsertRow[];
    database: string;
  }): Promise<void>;
  /**
   * The distinct rows held for these tenants; empty when there are none. Throws
   * `LwqlPushedKeyMapReadBackLimitError` past twice the tenant count.
   */
  abstract findPresentRows(input: {
    organizationId: string;
    tenantIds: readonly string[];
    database: string;
  }): Promise<LwqlKeyMapInsertRow[]>;
  /**
   * One page of the tenants the server holds rows for outside the given ones, in id order and
   * after `afterTenantId` when given; a page shorter than the page size is the last.
   */
  abstract findForeignTenantIds(input: {
    tenantIds: readonly string[];
    database: string;
    afterTenantId?: string;
  }): Promise<string[]>;
}
