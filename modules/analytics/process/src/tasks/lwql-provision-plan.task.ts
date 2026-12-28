/**
 * What a LangWatchQL provisioning run is made of, read from the launching environment: the shared
 * server's plan, the private and staged servers beside it, and what each of those is built from.
 * @see specs/lwql/api.feature
 */
import {
  parseConnectionUrl,
  resolveClickHouseMigrationTaskConfig,
  resolveStagedClickHouseEndpoints,
} from "@langwatch/clickhouse-migrations";
import { createLogger } from "@langwatch/observability";
import { privateRouteNameOf } from "@langwatch/process-stores";

import { LangWatchQLProductionProvisioningService } from "../features/provisioning/services/langwatch-ql-production-provisioning.service.ts";
import { LangWatchQLSelfProvisioningService } from "../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { findKeyPeppers, resolveLwqlSource } from "../rules/lwql-default-credentials.rules.ts";
import {
  type LwqlPrivateKeyMapModes,
  parsePrivateKeyMapModes,
} from "../rules/lwql-private-key-map-mode.rules.ts";
import {
  type LwqlPrivatePostgresLogins,
  parsePrivatePostgresLogins,
} from "../rules/lwql-private-postgres-url.rules.ts";
import {
  type LwqlPrivateReaderPasswords,
  parsePrivateReaderPasswords,
} from "../rules/lwql-private-reader.rules.ts";
import type { LwqlPrivateEndpoint } from "./lwql-private-targets.task.ts";
import type { LwqlConvergencePlan } from "./lwql-provision.task.ts";

const lwqlProvisioning = LangWatchQLProductionProvisioningService.create();
const selfProvisioning = LangWatchQLSelfProvisioningService.create();

const logger = createLogger("langwatch:task:lwql-provision");

/** The shared server's plan, or why this environment gives none. */
export type LwqlSharedPlan =
  | { readonly kind: "off" }
  | { readonly kind: "incomplete"; readonly missing: string }
  | {
      readonly kind: "plan";
      readonly plan: LwqlConvergencePlan;
      /** The environment with the resolved passwords and mode filled in. */
      readonly source: Record<string, string | undefined>;
      readonly isDerived: boolean;
    };

/** Takes the launching environment with the runner's secrets chained in. */
export function sharedLwqlPlanOf({
  source: chained,
}: {
  source: Record<string, string | undefined>;
}): LwqlSharedPlan {
  const { source, isDerived } = resolveLwqlSource(chained);
  const request = selfProvisioning.request({ source });
  if (!request.requested) return { kind: "off" };
  if (!request.complete) return { kind: "incomplete", missing: request.missing };
  const plan: LwqlConvergencePlan = {
    request,
    names: lwqlProvisioning.names({ connection: request.connection }),
    sourceDatabase: () =>
      parseConnectionUrl({
        connectionUrl: source.CLICKHOUSE_URL,
        clusterName: source.CLICKHOUSE_CLUSTER,
      }).database,
    schema: lwqlProvisioning.postgresSchemaFromDatabaseUrl(source.DATABASE_URL),
    ...connectionLimitFields(source.DATABASE_URL),
    settings: source,
    openRepository: () =>
      ClickHouseLangWatchQLProvisioningRepository.open({ url: source.CLICKHOUSE_URL }),
  };
  return { kind: "plan", plan, source, isDerived };
}

/** What every private server's plan is built from beside its own route. */
interface PrivateTargetInputs {
  readonly sharedUrl: string | undefined;
  readonly keyPepper: string | undefined;
  readonly readerPasswords: LwqlPrivateReaderPasswords;
  readonly keyMapModes: LwqlPrivateKeyMapModes;
  readonly postgresLogins: LwqlPrivatePostgresLogins;
  readonly shared: LwqlConvergencePlan;
}

/**
 * The inputs for one organisation's staged server. A run warns of each variable that no server in
 * it reads, and the other organisations' servers are not in this one, so theirs are left out.
 */
export function stagedTargetInputsOf({
  organizationId,
  ...from
}: {
  organizationId: string;
  source: Record<string, string | undefined>;
  plan: LwqlConvergencePlan;
}): PrivateTargetInputs {
  const { keyMapModes, postgresLogins, ...inputs } = privateTargetInputsOf(from);
  const itsOwn = <V>(all: ReadonlyMap<string, V>) =>
    new Map([...all].filter(([id]) => id === organizationId));
  return {
    ...inputs,
    keyMapModes: { ...keyMapModes, modes: itsOwn(keyMapModes.modes), ignored: [] },
    postgresLogins: { byOrganization: itsOwn(postgresLogins.byOrganization), ignored: [] },
  };
}

export function privateTargetInputsOf({
  source,
  plan,
}: {
  source: Record<string, string | undefined>;
  plan: LwqlConvergencePlan;
}): PrivateTargetInputs {
  return {
    sharedUrl: source.CLICKHOUSE_URL,
    keyPepper: findKeyPeppers(source)[0],
    readerPasswords: parsePrivateReaderPasswords({ source, nameOf: privateRouteNameOf }),
    keyMapModes: parsePrivateKeyMapModes({ source, nameOf: privateRouteNameOf }),
    postgresLogins: parsePrivatePostgresLogins({ source, nameOf: privateRouteNameOf }),
    shared: plan,
  };
}

/** The pool size `DATABASE_URL` names, as plan fields: empty where it names none. */
function connectionLimitFields(databaseUrl: string | undefined): { connectionLimit?: number } {
  try {
    const limit = Number(new URL(databaseUrl ?? "").searchParams.get("connection_limit"));
    return Number.isInteger(limit) && limit > 0 ? { connectionLimit: limit } : {};
  } catch {
    return {};
  }
}

/**
 * The private and staged routes, or none: a malformed route variable warns and never fails the
 * upgrade. A staged server is provisioned before cut-over, so its first routed query finds it
 * ready.
 */
export function lwqlProvisioningEndpointsOf({
  source,
}: {
  source: Record<string, string | undefined>;
}): readonly LwqlPrivateEndpoint[] {
  return [
    ...endpointsOrNone({
      read: () => resolveClickHouseMigrationTaskConfig({ ...source }).privateEndpoints,
      family: "private",
    }),
    ...endpointsOrNone({
      read: () => resolveStagedClickHouseEndpoints({ ...source }),
      family: "staged",
    }),
  ];
}

/** One route family, or none: a broken staged family never drops the live private routes. */
function endpointsOrNone({
  read,
  family,
}: {
  read: () => readonly LwqlPrivateEndpoint[];
  family: "private" | "staged";
}): readonly LwqlPrivateEndpoint[] {
  try {
    return read();
  } catch (error) {
    // The error name only: a route's text can carry its credentials.
    logger.warn(
      { error: error instanceof Error ? error.name : typeof error, family },
      "LangWatchQL provisioning skipped a route family: its ClickHouse route variables could not be read",
    );
    return [];
  }
}
