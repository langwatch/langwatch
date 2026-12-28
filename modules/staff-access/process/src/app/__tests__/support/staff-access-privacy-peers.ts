/**
 * Data privacy as the privacy ops functions see it: each organization's one project is held at
 * Strict by its organization rule; any other project is not found and any other tier is not Strict.
 */
import {
  PiiModelScopeNeedsStrictError,
  type DataPrivacyApi,
  type PiiCheckTerms,
  type PiiCheckTermsWrite,
  type PiiModelKeptFreeWrite,
  type PiiModelScope,
  type PiiModelScopeWrite,
} from "@langwatch/data-privacy-contract";
import { ProjectNotFoundError } from "@langwatch/project-contract";

/** One day counted; its windows are the days asked for, so a call shows what it was given. */
const ONE_DAY = {
  day: "2026-12-22",
  wholeCharacters: 1_000_000,
  characters: 50_000,
  distinctCharacters: 40_000,
  unsearchedCharacters: 0,
  ourCostLowNanoUsd: 29_200_000,
  ourCostHighNanoUsd: 44_000_000,
  customerPriceNanoUsd: 25_000_000,
};

export type PrivacyPeerState = {
  /** Every scope write data privacy was asked for, with the audit rows written before it. */
  writes: (PiiModelScopeWrite & { auditRowsBefore: number })[];
  keptFree: (PiiModelKeptFreeWrite & { auditRowsBefore: number })[];
  checkTerms: (PiiCheckTermsWrite & { auditRowsBefore: number })[];
  reads: { organizationId: string; projectId: string }[];
  scopes: Map<string, PiiModelScope>;
};

/** The moment a charge set on this peer starts at. */
const CHARGED_SINCE = Date.UTC(2026, 11, 27, 6, 30);

function checkTermsAfter({ kind }: PiiCheckTermsWrite): PiiCheckTerms["terms"] {
  if (kind === "charged") return { kind, by: "staff", since: CHARGED_SINCE };
  return { kind: kind === "kept_free" ? kind : "not_accepted" };
}

export function privacyPeerState(): PrivacyPeerState {
  return { writes: [], keptFree: [], checkTerms: [], reads: [], scopes: new Map() };
}

export function privacyPeer({
  state,
  audit,
}: {
  state: PrivacyPeerState;
  audit: readonly unknown[];
}): Pick<
  DataPrivacyApi,
  | "findPiiReadAroundEstimates"
  | "getPiiModelScope"
  | "setPiiModelScope"
  | "setPiiModelKeptFree"
  | "setPiiCheckTerms"
> {
  const scopeOf = ({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId: string;
  }) => {
    if (projectId !== `${organizationId}_project`) throw new ProjectNotFoundError();
    return (
      state.scopes.get(projectId) ?? {
        projectId,
        level: "strict" as const,
        fields: [],
        skipCategories: [],
        setAt: "ORGANIZATION" as const,
        personalOnly: false,
      }
    );
  };
  return {
    findPiiReadAroundEstimates: async ({ days, ...project }) => {
      scopeOf(project);
      return [
        { ...ONE_DAY, windows: days },
        { ...ONE_DAY, day: "2026-12-21", windows: days },
      ];
    },
    getPiiModelScope: async (input) => {
      state.reads.push({ ...input });
      return scopeOf(input);
    },
    setPiiModelKeptFree: async (input) => {
      state.keptFree.push({ ...input, auditRowsBefore: audit.length });
      return { keptFree: input.keptFree, onFreeList: true };
    },
    setPiiCheckTerms: async (input) => {
      state.checkTerms.push({ ...input, auditRowsBefore: audit.length });
      return {
        terms: checkTermsAfter(input),
        monthlyMaximumNanoUsd:
          ((input.kind === "none" ? undefined : input.monthlyMaximumUsd) ?? 100) * 1e9,
        usedNanoUsd: 2_400_000_000,
        pausedUntil: input.kind === "kept_free" ? Date.UTC(2027, 0, 1) : null,
      };
    },
    setPiiModelScope: async (input) => {
      state.writes.push({ ...input, auditRowsBefore: audit.length });
      const current = scopeOf(input);
      if (input.scopeType !== "ORGANIZATION") {
        throw new PiiModelScopeNeedsStrictError({
          scopeType: input.scopeType,
          personalOnly: input.personalOnly,
        });
      }
      const written = {
        ...current,
        fields: [...input.fields],
        skipCategories: [...input.skipCategories],
        ...(input.readAround && { readAround: input.readAround }),
      };
      state.scopes.set(input.projectId, written);
      return written;
    },
  };
}
