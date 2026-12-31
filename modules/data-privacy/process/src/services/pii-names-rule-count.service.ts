/**
 * How many rules hide names in some project. An archived project, team or department keeps its
 * rule, which counts only while a live project still sits in that team or department.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import { type DataPrivacyPolicy, hidesNames } from "@langwatch/data-privacy-contract";

import type { DataPrivacyOrganizationDirectory } from "../app/data-privacy.app.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";

type ProjectPlacements = Pick<DataPrivacyProjectScopeService, "getScopeFactsForProjects">;

export class PiiNamesRuleCountService {
  static create({ scopes }: { scopes: ProjectPlacements }): PiiNamesRuleCountService {
    return new PiiNamesRuleCountService(scopes);
  }

  private constructor(private readonly scopes: ProjectPlacements) {}

  async count({
    rules,
    directory,
  }: {
    rules: readonly DataPrivacyPolicy[];
    directory: Pick<DataPrivacyOrganizationDirectory, "departments" | "teams" | "projects">;
  }): Promise<number> {
    const hiding = rules.filter(({ config }) => hidesNames(config.pii));
    const { departments, teams } = directory;
    const projects = directory.projects.filter(({ archived }) => !archived);
    const inUse = new Set([
      ...[...departments, ...teams].filter(({ archived }) => !archived).map(({ id }) => id),
      ...projects.flatMap(({ id, teamId }) => [id, teamId]),
    ]);
    const unused = hiding.filter(({ scopeType, scopeId }) => {
      return scopeType !== "ORGANIZATION" && !inUse.has(scopeId);
    });
    const live = hiding.length - unused.length;
    const left = unused.filter(({ scopeType }) => scopeType === "DEPARTMENT");
    if (left.length === 0) return live;
    const placed = await this.scopes.getScopeFactsForProjects({
      projectIds: projects.map(({ id }) => id),
    });
    const placedIn = new Set([...placed.values()].map(({ departmentId }) => departmentId));
    return live + left.filter(({ scopeId }) => placedIn.has(scopeId)).length;
  }
}
