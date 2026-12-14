/**
 * The cascade the Default Models table renders, as pure, DOM-free functions.
 * Contract: specs/model-providers/role-based-default-models.feature,
 *           specs/model-providers/model-default-config-cascade.feature.
 */

import type { WireOf } from "@langwatch/api/web";
import {
  isModelAllowedAsRoleDefault,
  UNSET_ROLE_FALLBACK,
  type ModelDefaultConfigSnapshot as StoredModelDefaultConfigSnapshot,
  type ModelDefaultEffective,
  type ModelProviderScopeType,
  type ModelRole,
} from "@langwatch/model-provider-contract";

/** A saved default as the browser holds one: its instants are ISO strings. */
type ModelDefaultConfigSnapshot = WireOf<StoredModelDefaultConfigSnapshot>;
import { toEpochMs } from "@langwatch/time";

import type { ScopeHierarchy } from "./provider-scope-filter.ts";
import { scopeBreadthRank } from "./scope-breadth.ts";

/** Each role column's header; the columns and their order are the contract's `MODEL_ROLES`. */
export const MODEL_ROLE_LABEL: Record<ModelRole, string> = {
  DEFAULT: "Default",
  FAST: "Fast",
  LANGY: "Langy",
  EMBEDDINGS: "Embeddings",
  INSTANT_EVALS: "Instant Evals",
  JUDGE: "Judge",
};

/** One tier of the cascade: a scope type and the id of the scope at that tier. */
export type AnchorScope = { type: ModelProviderScopeType; id: string };

/** `ModelDefaultEffective.scope` spells the tier in lower case; this is the map. */
const EFFECTIVE_SCOPE: Record<ModelProviderScopeType, "organization" | "team" | "project"> = {
  ORGANIZATION: "organization",
  TEAM: "team",
  PROJECT: "project",
};

/**
 * Broadest scope a config attaches to, in breadth order (organization, then
 * team, then project), tie-broken by name.
 */
function broadestScopeOfConfig(
  scopes: ModelDefaultConfigSnapshot["scopes"],
): ModelDefaultConfigSnapshot["scopes"][number] | undefined {
  return [...scopes].toSorted(
    (a, b) =>
      scopeBreadthRank(a.type) - scopeBreadthRank(b.type) ||
      (a.name ?? "").localeCompare(b.name ?? ""),
  )[0];
}

/** Orders config rows broadest scope first, then by that scope's name. */
export function compareConfigsByScopeThenName(
  a: ModelDefaultConfigSnapshot,
  b: ModelDefaultConfigSnapshot,
): number {
  const sa = broadestScopeOfConfig(a.scopes);
  const sb = broadestScopeOfConfig(b.scopes);
  const ra = sa ? scopeBreadthRank(sa.type) : Number.MAX_SAFE_INTEGER;
  const rb = sb ? scopeBreadthRank(sb.type) : Number.MAX_SAFE_INTEGER;
  return ra - rb || (sa?.name ?? "").localeCompare(sb?.name ?? "");
}

/**
 * Most-specific scope a policy attaches to (PROJECT > TEAM > ORGANIZATION).
 * The cell uses this as the cascade walk's anchor — a row showing "Team
 * Platform + Project edge" resolves at what the model on that project sees.
 */
export function mostSpecificScope(
  scopes: ModelDefaultConfigSnapshot["scopes"],
): AnchorScope | null {
  const project = scopes.find((scope) => scope.type === "PROJECT");
  if (project) return { type: "PROJECT", id: project.id };
  const team = scopes.find((scope) => scope.type === "TEAM");
  if (team) return { type: "TEAM", id: team.id };
  const organization = scopes.find((scope) => scope.type === "ORGANIZATION");
  if (organization) return { type: "ORGANIZATION", id: organization.id };
  return null;
}

/**
 * The anchor's own parent chain, most specific first: project walks project,
 * team, organization; team walks team, organization. A parent tier whose id
 * can't be resolved from the hierarchy is skipped rather than loosely matched.
 */
function cascadeChainFor(anchor: AnchorScope, hierarchy: ScopeHierarchy): AnchorScope[] {
  const organizationId = hierarchy.organization?.id ?? null;
  const chain: AnchorScope[] = [anchor];
  if (anchor.type === "PROJECT") {
    const teamId =
      (hierarchy.projects ?? []).find((project) => project.id === anchor.id)?.teamId ?? null;
    if (teamId) chain.push({ type: "TEAM", id: teamId });
  }
  if (anchor.type !== "ORGANIZATION" && organizationId) {
    chain.push({ type: "ORGANIZATION", id: organizationId });
  }
  return chain;
}

/**
 * Cascading walk for a single key, mirroring the server resolver's chain.
 * Chain ids come from `hierarchy` rather than matching parent tiers by type
 * alone, which would surface values from teams the anchor doesn't belong to.
 */
export function resolveAtScope({
  key,
  configs,
  anchor,
  hierarchy,
  accepts = () => true,
}: {
  key: string;
  configs: readonly ModelDefaultConfigSnapshot[];
  anchor: AnchorScope;
  hierarchy: ScopeHierarchy;
  /** A model the reading role cannot run is stepped over, as the server resolver does. */
  accepts?: (model: string) => boolean;
}): ModelDefaultEffective | null {
  for (const tier of cascadeChainFor(anchor, hierarchy)) {
    const matching = configs
      .filter((config) =>
        config.scopes.some((scope) => scope.type === tier.type && scope.id === tier.id),
      )
      .filter((config) => {
        const model = config.config[key];
        return !!model && accepts(model);
      })
      .toSorted((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt));
    const winner = matching[0];
    if (winner) {
      return {
        model: winner.config[key]!,
        source: "role_default",
        scope: EFFECTIVE_SCOPE[tier.type],
      };
    }
  }
  return null;
}

/**
 * A role column's cell at one scope: the role's own cascade, else its fallback role's
 * (Langy and Judge read Default) that the role can run, flagged `inherited` so it renders faded.
 */
export function resolveRoleAtScope({
  role,
  configs,
  anchor,
  hierarchy,
}: {
  role: ModelRole;
  configs: readonly ModelDefaultConfigSnapshot[];
  anchor: AnchorScope;
  hierarchy: ScopeHierarchy;
}): { model: string; inherited: boolean } | null {
  const own = resolveAtScope({ key: role, configs, anchor, hierarchy });
  if (own) return { model: own.model, inherited: false };
  const fallback = UNSET_ROLE_FALLBACK[role];
  if (!fallback) return null;
  const borrowed = resolveAtScope({
    key: fallback,
    configs,
    anchor,
    hierarchy,
    accepts: (model) => isModelAllowedAsRoleDefault(model, role),
  });
  return borrowed ? { model: borrowed.model, inherited: true } : null;
}
