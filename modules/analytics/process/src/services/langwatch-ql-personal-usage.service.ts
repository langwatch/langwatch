/**
 * Keeps the gateway spend views to what their reader may see: each run reading one leaves out the
 * keys and budgets the gateway names as someone else's, asked of its `*Api` at run time. A failed
 * lookup refuses the run, so spend is never read unfiltered.
 * @see specs/lwql/gateway-personal-usage.feature
 */
import {
  LangWatchQLReservedParameterSuppliedError,
  LangWatchQLUnavailableError,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import type { GatewayApi, GatewayBudgetReader } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import {
  checkCallerHiddenUsageParameter,
  NO_PERSONAL_USAGE_SCOPE,
  personalUsageScope,
  readsPersonalUsage,
  type HiddenPersonalUsage,
  type PersonalUsageScope,
} from "../rules/langwatch-ql-personal-usage.rules.ts";
import type { AcceptedLangWatchQL } from "../rules/langwatch-ql-validation-shape.rules.ts";

const logger = createLogger("langwatch:analytics:lwql:personal-usage");

type Dependencies = Readonly<{
  /** Null where nothing is bound to ask, so a run reading gateway spend is refused. */
  gateway: Pick<GatewayApi, "getHiddenPersonalUsage"> | null;
  projects: Pick<ProjectApi, "findOrganizationIds"> | null;
}>;

/** The run a filter is asked for: where its views live, what it reads and binds, and for whom. */
type PersonalUsageRun = Readonly<{
  database: string;
  validation: Pick<AcceptedLangWatchQL, "tables" | "parameters">;
  /** The caller's own parameter values. */
  parameters?: Readonly<Record<string, unknown>> | undefined;
  projectIds: readonly string[];
  protections: LangWatchQLProtections;
}>;

/** Asks the gateway whose spend a run's reader may not see. */
export class LangWatchQLPersonalUsageService {
  static create(dependencies: Dependencies): LangWatchQLPersonalUsageService {
    return new LangWatchQLPersonalUsageService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /**
   * The filter for each gateway spend view the run reads, and the hidden lists it binds; none when
   * it reads none or its reader sees every key in each organization its projects belong to.
   * @throws {LangWatchQLReservedParameterSuppliedError} when the caller claims a hidden list.
   * @throws {LangWatchQLUnavailableError} when the gateway cannot answer.
   */
  async filtersFor({
    database,
    validation,
    parameters,
    projectIds,
    protections,
  }: PersonalUsageRun): Promise<PersonalUsageScope> {
    const check = checkCallerHiddenUsageParameter({
      declared: validation.parameters,
      supplied: parameters,
    });
    if (check.kind === "claims") throw new LangWatchQLReservedParameterSuppliedError([check.name]);
    if (!readsPersonalUsage({ database, tables: validation.tables })) {
      return NO_PERSONAL_USAGE_SCOPE;
    }
    const hidden = await this.hiddenFrom({ projectIds, reader: gatewayReader(protections) });
    return personalUsageScope({ database, hidden });
  }

  /** What each organization of `projectIds` hides from `reader`, as one list. */
  private async hiddenFrom({
    projectIds,
    reader,
  }: {
    projectIds: readonly string[];
    reader: GatewayBudgetReader;
  }): Promise<HiddenPersonalUsage> {
    const { gateway, projects } = this.dependencies;
    if (!gateway || !projects) throw refusal({ error: new Error("no gateway is bound to ask") });
    const found = await projects.findOrganizationIds({ projectIds }).catch((error: unknown) => {
      throw refusal({ error });
    });
    if (found.length < new Set(projectIds).size) {
      throw refusal({ error: new Error("a project's organization was not found") });
    }
    const organizationIds = [...new Set(found.map(({ organizationId }) => organizationId))];
    const answers = await Promise.all(
      organizationIds.map((organizationId) =>
        gateway.getHiddenPersonalUsage({ organizationId, reader }),
      ),
    ).catch((error: unknown) => {
      throw refusal({ error });
    });
    return {
      virtualKeyIds: answers.flatMap(({ virtualKeyIds }) => virtualKeyIds),
      budgetIds: answers.flatMap(({ budgetIds }) => budgetIds),
      principalUserIds: answers.flatMap(({ principalUserIds }) => principalUserIds),
    };
  }
}

/** The run's refusal when the gateway cannot answer, logged with why. */
function refusal({ error }: { error: unknown }): LangWatchQLUnavailableError {
  logger.error({ error }, "gateway personal usage lookup failed; run refused");
  return new LangWatchQLUnavailableError({
    message: "Gateway spend cannot be read right now. Try again shortly.",
    retryable: true,
    reasons: [error instanceof Error ? error : new Error(String(error))],
  });
}

/** The gateway's reader for a run's: absent reads as a project key, which is no one. */
function gatewayReader({ reader }: LangWatchQLProtections): GatewayBudgetReader {
  if (!reader) return { kind: "projectKey" };
  return reader.kind === "member"
    ? { kind: "member", userId: reader.userId }
    : { kind: "apiKey", apiKeyId: reader.apiKeyId, userId: reader.userId };
}
