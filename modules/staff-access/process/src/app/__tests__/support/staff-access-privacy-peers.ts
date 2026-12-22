/**
 * Data privacy as the privacy ops functions see it: each organization's one project is held at
 * Strict by its organization rule; any other project is not found and any other tier is not Strict.
 */
import {
  PiiModelScopeNeedsStrictError,
  type DataPrivacyApi,
  type PiiModelKeptFreeWrite,
  type PiiModelScope,
  type PiiModelScopeWrite,
} from "@langwatch/data-privacy-contract";
import { ProjectNotFoundError } from "@langwatch/project-contract";

export type PrivacyPeerState = {
  /** Every scope write data privacy was asked for, with the audit rows written before it. */
  writes: (PiiModelScopeWrite & { auditRowsBefore: number })[];
  keptFree: (PiiModelKeptFreeWrite & { auditRowsBefore: number })[];
  reads: { organizationId: string; projectId: string }[];
  scopes: Map<string, PiiModelScope>;
};

export function privacyPeerState(): PrivacyPeerState {
  return { writes: [], keptFree: [], reads: [], scopes: new Map() };
}

export function privacyPeer({
  state,
  audit,
}: {
  state: PrivacyPeerState;
  audit: readonly unknown[];
}): Pick<DataPrivacyApi, "getPiiModelScope" | "setPiiModelScope" | "setPiiModelKeptFree"> {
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
    getPiiModelScope: async (input) => {
      state.reads.push({ ...input });
      return scopeOf(input);
    },
    setPiiModelKeptFree: async (input) => {
      state.keptFree.push({ ...input, auditRowsBefore: audit.length });
      return { keptFree: input.keptFree, onFreeList: true };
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
      };
      state.scopes.set(input.projectId, written);
      return written;
    },
  };
}
