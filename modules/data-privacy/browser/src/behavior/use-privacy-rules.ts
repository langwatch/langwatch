/**
 * The page's reads and writes from whichever anchor it was opened at: a project, or the
 * organization itself when no project is in scope (an organization with no project yet).
 */
import type {
  DataPrivacyConfig,
  DataPrivacyScopeType,
  DataPrivacySnapshot,
} from "@langwatch/data-privacy-contract";

import type { PrivacyAnchor } from "../model/privacy-anchor.ts";
import { dataPrivacyApi } from "./data-privacy-api.ts";

/** One rule target, as both procedure pairs take it. */
export type PrivacyRuleTarget = {
  scope: { scopeType: DataPrivacyScopeType; scopeId: string };
  personalOnly: boolean;
};

/** The snapshot read at the anchor, why it failed, and how to read it again. */
export function usePrivacySnapshot(anchor: PrivacyAnchor): {
  data: DataPrivacySnapshot | undefined;
  isLoading: boolean;
  /** The failed read, while no snapshot is held; null otherwise. */
  error: unknown;
  retry: () => void;
  invalidate: () => Promise<void>;
} {
  const utils = dataPrivacyApi.useUtils();
  const projectId = anchor.kind === "project" ? anchor.projectId : "";
  const organizationId = anchor.kind === "organization" ? anchor.organizationId : "";
  const project = dataPrivacyApi.dataPrivacy.getSnapshot.useQuery(
    { projectId },
    { enabled: anchor.kind === "project" },
  );
  const organization = dataPrivacyApi.dataPrivacy.getOrganizationSnapshot.useQuery(
    { organizationId },
    { enabled: anchor.kind === "organization" },
  );
  const read = anchor.kind === "project" ? project : organization;
  return {
    data: read.data,
    isLoading: read.isLoading,
    error: read.data === undefined ? (read.error ?? null) : null,
    retry: () => void read.refetch(),
    invalidate:
      anchor.kind === "project"
        ? () => utils.dataPrivacy.getSnapshot.invalidate({ projectId })
        : async () => {
            // Every project inherits the organization rules, so each cached project read is stale.
            await Promise.all([
              utils.dataPrivacy.getOrganizationSnapshot.invalidate({ organizationId }),
              utils.dataPrivacy.getSnapshot.invalidate(),
            ]);
          },
  };
}

/** Saves and removes a rule through the procedure pair the anchor names. */
export function usePrivacyRuleWrites(anchor: PrivacyAnchor): {
  save: (input: PrivacyRuleTarget & { config: DataPrivacyConfig }) => Promise<unknown>;
  remove: (input: PrivacyRuleTarget) => Promise<unknown>;
  isSaving: boolean;
  isRemoving: boolean;
} {
  const setForScope = dataPrivacyApi.dataPrivacy.setForScope.useMutation();
  const removeForScope = dataPrivacyApi.dataPrivacy.removeForScope.useMutation();
  const setForOrganizationScope = dataPrivacyApi.dataPrivacy.setForOrganizationScope.useMutation();
  const removeForOrganizationScope =
    dataPrivacyApi.dataPrivacy.removeForOrganizationScope.useMutation();

  return {
    save: (input) =>
      anchor.kind === "project"
        ? setForScope.mutateAsync({ projectId: anchor.projectId, ...input })
        : setForOrganizationScope.mutateAsync({ organizationId: anchor.organizationId, ...input }),
    remove: (input) =>
      anchor.kind === "project"
        ? removeForScope.mutateAsync({ projectId: anchor.projectId, ...input })
        : removeForOrganizationScope.mutateAsync({
            organizationId: anchor.organizationId,
            ...input,
          }),
    isSaving: setForScope.isPending || setForOrganizationScope.isPending,
    isRemoving: removeForScope.isPending || removeForOrganizationScope.isPending,
  };
}
