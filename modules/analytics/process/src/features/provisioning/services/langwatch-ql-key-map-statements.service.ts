/**
 * The key map a server holds apart from the structural statements: a pushed local table, or a
 * PostgreSQL-engine one over an external collection (ADR-200).
 * @see specs/lwql/isolation.feature
 */

import { isKeyMapReplaced } from "../../../rules/lwql-pushed-key-map-engine.rules.ts";
import {
  LangWatchQLAccessModelService,
  type LangWatchQLNames,
} from "../../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLPostgresViewsService } from "./langwatch-ql-postgres-views.service.ts";

const accessModel = LangWatchQLAccessModelService.create();
const postgresViews = LangWatchQLPostgresViewsService.create();

/** A pushed server's engines, as its system tables answer them; its key map is built from them. */
export interface LwqlPushedKeyMapTable {
  /** `system.databases.engine` of the server's database; absent where it has none yet. */
  readonly databaseEngine: string | undefined;
  /** `system.tables.engine` of its key map; absent where it holds none yet. */
  readonly existingEngine: string | undefined;
}

export class LangWatchQLKeyMapStatementsService {
  static create(): LangWatchQLKeyMapStatementsService {
    return new LangWatchQLKeyMapStatementsService();
  }

  /** A key map made apart from the structural statements: pushed, or PostgreSQL-engine. */
  separateStatements({
    names,
    sourceDatabase,
    schema,
    externalCollection,
    pushedKeyMap,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    schema: string;
    externalCollection: string | undefined;
    pushedKeyMap: LwqlPushedKeyMapTable | undefined;
  }): string[] {
    if (pushedKeyMap !== undefined) {
      const { databaseEngine } = pushedKeyMap;
      return [
        accessModel.keyMapTableStatement({
          names,
          sourceDatabase,
          databaseEngine,
          replace: isKeyMapReplaced(pushedKeyMap),
        }),
      ];
    }
    if (externalCollection === undefined) return [];
    return [
      postgresViews.keyMapEngineTableStatement({ names, collection: externalCollection, schema }),
    ];
  }
}
