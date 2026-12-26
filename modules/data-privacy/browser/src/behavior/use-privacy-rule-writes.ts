/**
 * The page's rule writes from whichever anchor it was opened at: a project, or the
 * organization itself when no project is in scope (an organization with no project yet).
 */
import type { DataPrivacyConfig, DataPrivacyScopeType } from "@langwatch/data-privacy-contract";

import type { PrivacyAnchor } from "../model/privacy-anchor.ts";
import { dataPrivacyApi } from "./data-privacy-api.ts";

/** One rule target, as both procedure pairs take it. */
export type PrivacyRuleTarget = {
  scope: { scopeType: DataPrivacyScopeType; scopeId: string };
  personalOnly: boolean;
};

/** An admin accepted paying for the PII redaction LangWatch paid for until this write. */
type PaidPii = { acceptPaidPii?: true };

/** Saves and removes a rule through the procedure pair the anchor names. */
export function usePrivacyRuleWrites(anchor: PrivacyAnchor): {
  save: (input: PrivacyRuleTarget & PaidPii & { config: DataPrivacyConfig }) => Promise<unknown>;
  remove: (input: PrivacyRuleTarget & PaidPii) => Promise<unknown>;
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
