/**
 * The PostgreSQL engine tables one self-provisioning run creates, and how each is bound: its
 * collection, schema and credential stamp (ADR-159).
 * @see specs/lwql/api.feature
 */

import type { LwqlCollectionState } from "../../../repositories/langwatch-ql-provisioning.repository.ts";
import type { LangWatchQLNames } from "../../../services/langwatch-ql-access-model.service.ts";
import type { LangWatchQLViewDefinition } from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  LangWatchQLCollectionBindingService,
  type LwqlAccessModelMode,
  type LwqlPostgresSettings,
} from "./langwatch-ql-collection-binding.service.ts";
import { LangWatchQLPostgresViewsService } from "./langwatch-ql-postgres-views.service.ts";

const collectionBinding = LangWatchQLCollectionBindingService.create();
const postgresViews = LangWatchQLPostgresViewsService.create();

/** How each engine table of one run is bound: its collection, schema and credential stamp. */
export interface LwqlEngineTableBinding {
  readonly collectionFor: (table: string) => string;
  readonly schema: string;
  readonly credentialFingerprint: string | undefined;
}

export class LangWatchQLEngineTableBindingService {
  static create(): LangWatchQLEngineTableBindingService {
    return new LangWatchQLEngineTableBindingService();
  }

  private constructor() {}

  /** An external collection binds every table; else the mode and the server pick per table. */
  bind({
    names,
    mode,
    server,
    externalCollection,
    postgres,
    schema,
    collectionLoaded,
  }: {
    names: LangWatchQLNames;
    mode: LwqlAccessModelMode;
    server: LwqlCollectionState;
    externalCollection: string | undefined;
    postgres: LwqlPostgresSettings;
    schema: string;
    /** ClickHouse holds the app's collection values, so each table is stamped with them. */
    collectionLoaded: boolean;
  }): LwqlEngineTableBinding {
    return {
      collectionFor: (table) =>
        externalCollection ?? collectionBinding.collectionFor({ names, mode, server, table }),
      schema,
      credentialFingerprint: collectionLoaded
        ? collectionBinding.credentialFingerprint({ postgres, schema })
        : undefined,
    };
  }

  /** One engine table per PostgreSQL dataset, each on the collection `collectionFor` picks. */
  statements({
    names,
    engineTable,
    views,
  }: {
    names: LangWatchQLNames;
    engineTable: LwqlEngineTableBinding;
    views: readonly LangWatchQLViewDefinition[];
  }): string[] {
    const { collectionFor, schema, credentialFingerprint } = engineTable;
    return views.flatMap((view) =>
      postgresViews.engineTableStatements({
        names,
        collection: collectionFor(view.sourceTable),
        schema,
        views: [view],
        ...(credentialFingerprint === undefined ? {} : { credentialFingerprint }),
      }),
    );
  }
}
