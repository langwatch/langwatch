/**
 * Keeps the gateway spend views to what their reader may see: each run reading one leaves out the
 * keys and budgets the gateway names as someone else's, and other members' GROUP buckets, asked
 * of its `*Api` at run time. A failed lookup refuses the run, so spend is never read unfiltered.
 * @see specs/lwql/gateway-personal-usage.feature
 */
import {
  LangWatchQLUnavailableError,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import type { GatewayApi, GatewayBudgetReader } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import {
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

/** The run a filter is asked for: where its views live, what it reads, and for whom. */
type PersonalUsageRun = Readonly<{
  database: string;
  validation: Pick<AcceptedLangWatchQL, "tables">;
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
   * The filter for each gateway spend view the run reads, and the values it binds; none when it
   * reads none or its reader sees every member's spend in each organization of its projects. The
   * caller may not claim those names: validation refuses them first.
   * @throws {LangWatchQLUnavailableError} when the gateway cannot answer.
   */
  async filtersFor({
    database,
    validation,
    projectIds,
    protections,
  }: PersonalUsageRun): Promise<PersonalUsageScope> {
    if (!readsPersonalUsage({ database, tables: validation.tables })) {
      return NO_PERSONAL_USAGE_SCOPE;
    }
    const hidden = await this.hiddenFrom({ projectIds, reader: gatewayReader(protections) });
    return personalUsageScope({ database, hidden });
  }

  /**
   * What each organization of `projectIds` hides from `reader`, as one answer: other members'
   * GROUP buckets are left out everywhere if any organization leaves them out.
   */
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
      hidesOtherMembers: answers.some(({ seesOthers }) => !seesOthers),
      readerUserId: personOf(reader),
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

/** The user `reader` acts for, or '' for no one: the only GROUP bucket owner it may see. */
function personOf(reader: GatewayBudgetReader): string {
  return reader.kind === "projectKey" || reader.kind === "system" ? "" : (reader.userId ?? "");
}

/** The gateway's reader for a run's: absent reads as a project key, which is no one. */
function gatewayReader({ reader }: LangWatchQLProtections): GatewayBudgetReader {
  if (!reader) return { kind: "projectKey" };
  return reader.kind === "member"
    ? { kind: "member", userId: reader.userId }
    : { kind: "apiKey", apiKeyId: reader.apiKeyId, userId: reader.userId };
}
