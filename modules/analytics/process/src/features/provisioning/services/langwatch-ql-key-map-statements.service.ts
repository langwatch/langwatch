/**
 * The key map a server holds apart from the structural statements: a pushed local table, or a
 * PostgreSQL-engine one over an external collection, with a local copy of it or not (ADR-200).
 * @see specs/lwql/isolation.feature
 */

import { localKeyMapTableStatement } from "../../../rules/lwql-local-key-map.rules.ts";
import { isKeyMapReplaced } from "../../../rules/lwql-pushed-key-map-engine.rules.ts";
import {
  LangWatchQLAccessModelService,
  type LangWatchQLNames,
} from "../../../services/langwatch-ql-access-model.service.ts";
import { LWQL_PROJECT_KEYS_VIEW } from "../rules/lwql-scoped-view.rules.ts";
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

/** A server that keeps a local copy of its PostgreSQL key rows. */
export interface LwqlLocalKeyMapTable {
  /** `system.databases.engine` of the server's database. */
  readonly databaseEngine: string | undefined;
}

/** What a private server's key map is, where it is not the plain table of the shared server. */
export interface LwqlPrivateKeyMap {
  /**
   * The organisation's key map is pushed (ADR-200): a local table, and no PostgreSQL-engine
   * table, collection or view over one, so nothing on the server reads LangWatch's PostgreSQL.
   */
  pushedKeyMap?: LwqlPushedKeyMapTable | undefined;
  /** Beside a PostgreSQL-engine key map: the row policies read a local copy of it instead. */
  localKeyMap?: LwqlLocalKeyMapTable | undefined;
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
    localKeyMap,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    schema: string;
    externalCollection: string | undefined;
  } & LwqlPrivateKeyMap): string[] {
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
    const engineTable = (named: LangWatchQLNames) =>
      postgresViews.keyMapEngineTableStatement({
        names: named,
        collection: externalCollection,
        schema,
      });
    if (localKeyMap === undefined) return [engineTable(names)];
    return [
      engineTable({ ...names, keyMapTable: LWQL_PROJECT_KEYS_VIEW }),
      localKeyMapTableStatement({ database: sourceDatabase, ...localKeyMap }),
    ];
  }
}
