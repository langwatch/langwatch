/**
 * LangWatchQL on the staged server of an organization that is about to move there: its access
 * model and its project keys, so its first query after the switch answers.
 * @see specs/private-dataplane/clickhouse-live-switch.feature
 */
import { resolveStagedClickHouseEndpoints } from "@langwatch/clickhouse-migrations";
import type { ProjectLwqlKey } from "@langwatch/project-contract";

import { ClickHouseLangWatchQLProvisioningRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { LwqlPushedKeyMapClickHouseRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-pushed-key-map.repository.ts";
import type { LwqlProvisioningDatabase } from "../repositories/langwatch-ql-postgres.repository.ts";
import {
  type LwqlSecretFamilyLookup,
  type LwqlSecretLookup,
  withChainedSecrets,
} from "../rules/lwql-default-credentials.rules.ts";
import { keyMapModeOf } from "../rules/lwql-private-key-map-mode.rules.ts";
import { readPrivateRoute } from "../rules/lwql-private-route.rules.ts";
import { planLwqlPushedKeyMap } from "../rules/lwql-pushed-key-map.rules.ts";
import {
  type LwqlPrivateEndpoint,
  provisionLwqlPrivateTargets,
} from "./lwql-private-targets.task.ts";
import {
  privateTargetInputsOf,
  sharedLwqlPlanOf,
  stagedTargetInputsOf,
} from "./lwql-provision-plan.task.ts";
import { convergeLwqlPrivateClickHouse } from "./lwql-provision.task.ts";

/** Bounds each request to the staged server. */
const REQUEST_TIMEOUT_MS = 15_000;

/** The staged server cannot answer LangWatchQL, so its organization must not be sent there. */
export class LwqlStagedServerError extends Error {
  readonly code = "lwql_staged_server_not_ready";

  constructor(reason: string) {
    super(`LangWatchQL is not ready on the staged server: ${reason}`);
    this.name = "LwqlStagedServerError";
  }
}

export interface LwqlStagedServerInput {
  readonly organizationId: string;
  readonly database: LwqlProvisioningDatabase;
  /** The organization's projects with their LangWatchQL keys, read anew by each fill. */
  readonly findProjects: () => Promise<readonly ProjectLwqlKey[]>;
  /** The environment the launching process was configured with. */
  readonly source: Record<string, string | undefined>;
  /** The runner's secrets chain, so the passwords match what the api and worker derive. */
  readonly lookup?: LwqlSecretLookup | undefined;
  readonly lookupFamily?: LwqlSecretFamilyLookup | undefined;
}

type SharedPlan = Extract<ReturnType<typeof sharedLwqlPlanOf>, { kind: "plan" }>;

/** Provisions one organization's staged server, and throws where a private route only warns. */
export class LwqlStagedServer {
  private constructor(
    private readonly input: LwqlStagedServerInput,
    private readonly shared: SharedPlan,
    private readonly endpoint: LwqlPrivateEndpoint,
  ) {}

  /** Reads the configuration alone, and throws where it could not provision the server. */
  static async open(input: LwqlStagedServerInput): Promise<LwqlStagedServer> {
    const { source: environment, lookup, lookupFamily, organizationId } = input;
    const source = await withChainedSecrets({ environment, lookup, lookupFamily });
    const shared = sharedLwqlPlanOf({ source });
    if (shared.kind === "off") {
      throw new LwqlStagedServerError(
        "this process has no LangWatchQL settings. Give it the app's own, or set " +
          "SKIP_LWQL_PROVISION=true where the deployment has no LangWatchQL",
      );
    }
    if (shared.kind === "incomplete") {
      throw new LwqlStagedServerError(`these settings are missing: ${shared.missing}`);
    }
    const endpoint = resolveStagedClickHouseEndpoints({ ...shared.source }).find(
      (staged) => staged.organizationId === organizationId,
    );
    if (endpoint === undefined) {
      throw new LwqlStagedServerError("the organization has no staged route");
    }
    return new LwqlStagedServer(input, shared, endpoint);
  }

  /** The access model, with a sole row policy on every table; the shared server is not touched. */
  async provision(): Promise<void> {
    const { database, organizationId } = this.input;
    const { source, plan } = this.shared;
    const provisioned = await provisionLwqlPrivateTargets({
      endpoints: [this.endpoint],
      ...stagedTargetInputsOf({ source, plan, organizationId }),
      converge: (privatePlan) => convergeLwqlPrivateClickHouse({ database, plan: privatePlan }),
    });
    if (!provisioned.includes(organizationId)) {
      throw new LwqlStagedServerError("its provisioning failed, and the warning before says why");
    }
  }

  /**
   * Writes the project keys the server lacks and returns how many. The periodic push reaches a
   * server only once it serves, minutes after a switch. A server that reads its keys from
   * PostgreSQL, or copies them from there, needs none.
   */
  async fillProjectKeys(): Promise<number> {
    const { organizationId, findProjects } = this.input;
    const { keyMapModes } = privateTargetInputsOf(this.shared);
    const keyMap = keyMapModeOf({ organizationId, parsed: keyMapModes });
    if (keyMap.kind !== "mode" || keyMap.mode !== "pushed") return 0;
    const { url } = this.endpoint;
    const read = readPrivateRoute({ url });
    if ("refusal" in read) throw new LwqlStagedServerError(read.refusal);
    const { database } = read.route;
    const projects = await findProjects();
    const { statements, close } = ClickHouseLangWatchQLProvisioningRepository.openStatements({
      url,
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
    });
    try {
      const keyMapTable = LwqlPushedKeyMapClickHouseRepository.create({ statements });
      const tenantIds = projects.map(({ id }) => id);
      const { rowsToInsert } = planLwqlPushedKeyMap({
        organizationId,
        projects,
        presentRows: await keyMapTable.findPresentRows({ organizationId, tenantIds, database }),
        serverTenantIds: [],
      });
      await keyMapTable.insertRows({ rows: rowsToInsert, database });
      return rowsToInsert.length;
    } finally {
      await close();
    }
  }
}
