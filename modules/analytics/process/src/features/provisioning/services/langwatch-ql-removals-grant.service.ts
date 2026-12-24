/**
 * The grant LangWatchQL's reader needs before a view reads the removed traces, and the views on
 * the wrong side of it (ADR-217 §4).
 * @see modules/trace/specs/trace-removal.feature
 */

import { TRACE_REMOVAL_READ_COLUMNS, TRACE_REMOVALS_TABLE } from "@langwatch/clickhouse-markers";

import type { LangWatchQLNames } from "../../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLViewProvisioningService } from "./langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "./langwatch-ql-view-statements.service.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();

export class LangWatchQLRemovalsGrantService {
  static create(): LangWatchQLRemovalsGrantService {
    return new LangWatchQLRemovalsGrantService();
  }

  private constructor() {}

  /** The grant the reader must hold before any view body reads the removals (ADR-217 §4). */
  traceRemovalsGrant({
    names,
    sourceDatabase,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
  }): {
    user: string;
    database: string;
    table: string;
    columns: readonly string[];
  } {
    return {
      user: names.restrictedUser,
      database: sourceDatabase,
      table: TRACE_REMOVALS_TABLE,
      columns: TRACE_REMOVAL_READ_COLUMNS,
    };
  }

  /** The views, twins included, whose body reads the removals once the grant is held. */
  removalReadingViews({
    names,
    sourceDatabase,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
  }): string[] {
    return viewProvisioning.removalReadingViewNames({
      names,
      sourceDatabase,
      dedup: SHIPPED_LWQL_DEDUP,
    });
  }

  /**
   * Views on the wrong side of the removals grant: held, a present view that should read the
   * removals and does not; not held, any view that reads them, which the reader cannot run.
   */
  removalDrift({
    granted,
    reading,
    present,
    naming,
  }: {
    granted: boolean;
    reading: readonly string[];
    present: readonly string[];
    naming: readonly string[];
  }): string[] {
    if (!granted) return [...naming];
    return reading.filter((name) => present.includes(name) && !naming.includes(name));
  }
}
