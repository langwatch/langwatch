/**
 * The reader's access model as the SQL path writes it: with the app's own PostgreSQL collection or
 * the server's, and on the terms a managed server sets.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createHash } from "node:crypto";

import {
  DEFAULT_LWQL_RESOURCE_LIMITS,
  type LangWatchQLResourceLimits,
} from "@langwatch/analytics-contract/langwatch-ql-limits";

import { policyNameOfReader } from "../../../rules/lwql-managed-server.rules.ts";
import {
  LangWatchQLAccessModelDefinitionService,
  type LwqlAccessModelDefinition,
} from "../../../services/langwatch-ql-access-model-definition.service.ts";
import type { LangWatchQLNames } from "../../../services/langwatch-ql-access-model.service.ts";
import {
  LangWatchQLCollectionBindingService,
  type LwqlAccessModelMode,
  type LwqlPostgresSettings,
} from "./langwatch-ql-collection-binding.service.ts";
import { LangWatchQLExternalCollectionAccessModelService } from "./langwatch-ql-external-collection-access-model.service.ts";

const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();
const collectionBinding = LangWatchQLCollectionBindingService.create();
const externalCollectionAccessModel = LangWatchQLExternalCollectionAccessModelService.create();

/** What a server asks of its reader beyond the shipped model; all absent on a self-run one. */
export interface LwqlReaderTerms {
  /** The profile's limits, where the server allows less than the shipped ones. */
  readonly limits?: LangWatchQLResourceLimits;
  /** System tables the server shows every user, which the reader is given no row of. */
  readonly hiddenSystemTables?: readonly string[];
  /** Profile settings that make the server answer as a self-run server does. */
  readonly serverSettings?: Readonly<Record<string, number | string>>;
  /** Whether each row policy's name carries the reader, so readers never share one. */
  readonly policiesNamedByReader?: boolean;
}

export class LangWatchQLReaderModelService {
  static create(): LangWatchQLReaderModelService {
    return new LangWatchQLReaderModelService();
  }

  private constructor() {}

  build({
    names,
    restrictedPassword,
    sourceDatabase,
    ownCollection,
    terms: {
      limits = DEFAULT_LWQL_RESOURCE_LIMITS,
      hiddenSystemTables = [],
      serverSettings = {},
      policiesNamedByReader = false,
    } = {},
  }: {
    names: LangWatchQLNames;
    restrictedPassword: string;
    sourceDatabase: string;
    /** The collection the app writes itself; absent where the server's config holds it or none. */
    ownCollection?: { postgres: LwqlPostgresSettings; mode: LwqlAccessModelMode } | undefined;
    terms?: LwqlReaderTerms;
  }): LwqlAccessModelDefinition {
    const model =
      ownCollection === undefined
        ? externalCollectionAccessModel.build({ names, restrictedPassword, sourceDatabase, limits })
        : accessModelDefinition.build({
            names,
            passwordSha256Hex: createHash("sha256").update(restrictedPassword).digest("hex"),
            namedCollection: collectionBinding.namedCollectionValues({ names, ...ownCollection }),
            sourceDatabase,
            limits,
          });
    const reader = names.restrictedUser;
    const named = policiesNamedByReader
      ? model.rowPolicies.map((policy) =>
          // One on a system table has the reader in its name on every server.
          policy.database === "system"
            ? policy
            : { ...policy, name: policyNameOfReader({ reader, name: policy.name }) },
        )
      : model.rowPolicies;
    // Named by the reader too: a policy of the same name would replace another reader's.
    // Restrictive, so a policy the server gives every user cannot show the rows again.
    const hidden = hiddenSystemTables.map((table) => ({
      name: policyNameOfReader({ reader, name: `hidden_${table}` }),
      database: "system",
      table,
      predicate: "0",
      restrictive: true,
    }));
    const answers = Object.entries(serverSettings).map(
      ([name, value]) =>
        ({ name, value, quoted: typeof value === "string", constraint: "const" }) as const,
    );
    return {
      ...model,
      profile: { ...model.profile, settings: [...model.profile.settings, ...answers] },
      rowPolicies: [...named, ...hidden],
    };
  }
}
