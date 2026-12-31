/**
 * How many rules hide names in some project. An archived project, team or department keeps its
 * rule, which counts only while a live project still sits in that team or department.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import { type DataPrivacyPolicy, hidesNames } from "@langwatch/data-privacy-contract";

import type { DataPrivacyOrganizationDirectory } from "../app/data-privacy.app.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";

type ProjectPlacements = Pick<DataPrivacyProjectScopeService, "getScopeFactsForProjects">;

type NamesRulesInput = Readonly<{
  rules: readonly DataPrivacyPolicy[];
  directory: Pick<DataPrivacyOrganizationDirectory, "departments" | "teams" | "projects">;
}>;

export class PiiNamesRuleCountService {
  static create({ scopes }: { scopes: ProjectPlacements }): PiiNamesRuleCountService {
    return new PiiNamesRuleCountService(scopes);
  }

  private constructor(private readonly scopes: ProjectPlacements) {}

  async count(input: NamesRulesInput): Promise<number> {
    return (await this.listInUse(input)).length;
  }

  /** The rules of `rules` that hide names in some project. */
  async listInUse({ rules, directory }: NamesRulesInput): Promise<DataPrivacyPolicy[]> {
    const hiding = rules.filter(({ config }) => hidesNames(config.pii));
    const { departments, teams } = directory;
    const projects = directory.projects.filter(({ archived }) => !archived);
    const inUse = new Set([
      ...[...departments, ...teams].filter(({ archived }) => !archived).map(({ id }) => id),
      ...projects.flatMap(({ id, teamId }) => [id, teamId]),
    ]);
    const isLive = ({ scopeType, scopeId }: DataPrivacyPolicy) =>
      scopeType === "ORGANIZATION" || inUse.has(scopeId);
    const isLeft = (rule: DataPrivacyPolicy) => rule.scopeType === "DEPARTMENT" && !isLive(rule);
    if (!hiding.some(isLeft)) return hiding.filter(isLive);
    const placed = await this.scopes.getScopeFactsForProjects({
      projectIds: projects.map(({ id }) => id),
    });
    // A rule for personal projects only is followed by a personal project alone.
    const isFollowed = ({ scopeId, personalOnly }: DataPrivacyPolicy) =>
      [...placed.values()].some(
        ({ departmentId, isPersonal }) => departmentId === scopeId && (isPersonal || !personalOnly),
      );
    return hiding.filter((rule) => isLive(rule) || (isLeft(rule) && isFollowed(rule)));
  }
}
