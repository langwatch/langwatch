/**
 * The copies another module fills for a LangWatchQL join, the mark that says a server's copy is
 * whole, and the views on the wrong side of it: a join reads its copy only once marked.
 * @see specs/coding-agent/session-attributes.feature
 */

import { LWQL_VIEW_CATALOG } from "../../../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLNames } from "../../../services/langwatch-ql-access-model.service.ts";
import type {
  LangWatchQLFilledJoin,
  LangWatchQLViewDefinition,
} from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLSqlTextService } from "../../../services/langwatch-ql-sql-text.service.ts";
import { LangWatchQLViewProvisioningService } from "./langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "./langwatch-ql-view-statements.service.ts";

const sqlText = LangWatchQLSqlTextService.create();
const viewProvisioning = LangWatchQLViewProvisioningService.create();

export class LangWatchQLFilledJoinsService {
  static create(): LangWatchQLFilledJoinsService {
    return new LangWatchQLFilledJoinsService();
  }

  private constructor() {}

  /** Every filled copy the views' joins declare, once each. */
  filledJoins({
    views = LWQL_VIEW_CATALOG,
  }: {
    views?: readonly LangWatchQLViewDefinition[];
  } = {}): LangWatchQLFilledJoin[] {
    const byTable = new Map<string, LangWatchQLFilledJoin>();
    for (const view of views) {
      const filled = view.join?.filled;
      if (filled && !byTable.has(filled.table)) byTable.set(filled.table, filled);
    }
    return [...byTable.values()];
  }

  /** Where a copy's mark is read: the copy, qualified, and its mark row's column and value. */
  markOf({ join, sourceDatabase }: { join: LangWatchQLFilledJoin; sourceDatabase: string }): {
    table: string;
    column: string;
    value: string;
  } {
    const database = sqlText.assertIdentifier(sourceDatabase, "sourceDatabase");
    return {
      table: `${database}.${sqlText.assertIdentifier(join.table, "filled table")}`,
      column: sqlText.assertIdentifier(join.markColumn, "mark column"),
      value: join.markValue,
    };
  }

  /** The views, twins included, whose body reads the copy `table` once it is marked. */
  readingViews({
    names,
    sourceDatabase,
    table,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    table: string;
  }): string[] {
    return viewProvisioning.filledReadingViewNames({
      names,
      sourceDatabase,
      dedup: SHIPPED_LWQL_DEDUP,
      table,
    });
  }

  /**
   * Views on the wrong side of a copy's mark: marked, a present view that should read the copy
   * and does not; unmarked, any view that reads it, whose copy is not yet whole.
   */
  filledDrift({
    marked,
    reading,
    present,
    naming,
  }: {
    marked: boolean;
    reading: readonly string[];
    present: readonly string[];
    naming: readonly string[];
  }): string[] {
    if (!marked) return [...naming];
    return reading.filter((name) => present.includes(name) && !naming.includes(name));
  }
}
