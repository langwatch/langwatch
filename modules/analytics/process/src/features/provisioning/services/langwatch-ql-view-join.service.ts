/**
 * The second relation a joined LangWatchQL view reads: its table, a derived relation over it, or
 * the filled copy read in its place once marked.
 * @see specs/coding-agent/session-attributes.feature
 */

import type { LangWatchQLViewDefinition } from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLSqlTextService } from "../../../services/langwatch-ql-sql-text.service.ts";

const sqlText = LangWatchQLSqlTextService.create();

export class LangWatchQLViewJoinService {
  static create(): LangWatchQLViewJoinService {
    return new LangWatchQLViewJoinService();
  }

  private constructor() {}

  /**
   * Qualifies a joined-table column, passed to a column's expression as its
   * `joined` argument. `undefined` for a single-table view, so a column there
   * cannot reference a table the view does not read.
   */
  deriveJoinedColumnQualifier(
    view: LangWatchQLViewDefinition,
  ): ((name: string) => string) | undefined {
    const { join } = view;
    if (!join) {
      return undefined;
    }

    return (name: string) =>
      `${sqlText.assertIdentifier(join.alias, "join alias")}.${sqlText.quotedColumn(name)}`;
  }

  /**
   * The `<kind> JOIN <table> AS <alias> ON <predicate>` clause, or `""` for a
   * single-table view, which is what keeps every existing view's SQL identical.
   * The joined table lives in the same source database as the primary.
   */
  relationClause({
    view,
    sourceDatabase,
    floor,
    filledTables,
  }: {
    view: LangWatchQLViewDefinition;
    sourceDatabase: string;
    /** The floored twin's lower bound, handed to a derived relation. */
    floor: string | undefined;
    /** The filled copies marked on this target, which a join reads in its table's place. */
    filledTables: ReadonlySet<string>;
  }): string {
    const { join } = view;
    if (!join) {
      return "";
    }

    const relation = joinedRelation({ view, join, sourceDatabase, floor, filledTables });
    return (
      `\n${join.kind ?? "INNER"} JOIN ${relation} ` +
      `AS ${sqlText.assertIdentifier(join.alias, "join alias")} ON ${join.on}`
    );
  }
}

/** The marked filled copy, else the join's derived relation, else its table as it stands. */
function joinedRelation({
  view,
  join,
  sourceDatabase,
  floor,
  filledTables,
}: {
  view: LangWatchQLViewDefinition;
  join: NonNullable<LangWatchQLViewDefinition["join"]>;
  sourceDatabase: string;
  floor: string | undefined;
  filledTables: ReadonlySet<string>;
}): string {
  const database = sqlText.assertIdentifier(sourceDatabase, "sourceDatabase");
  const table = `${database}.${sqlText.assertIdentifier(join.table, "join table")}`;
  const source = `${database}.${sqlText.assertIdentifier(view.sourceTable, "source table")}`;
  const floored = floor === undefined ? {} : { floor };
  const { filled } = join;
  if (filled !== undefined && filledTables.has(filled.table)) {
    const copy = filled.select({
      table: `${database}.${sqlText.assertIdentifier(filled.table, "filled table")}`,
      source,
      ...floored,
    });
    return `(\n${copy}\n)`;
  }

  const derived = join.select?.({ table, source, ...floored });
  return derived === undefined ? table : `(\n${derived}\n)`;
}
