/**
 * The page's snapshot read from whichever anchor it was opened at: a project, or the
 * organization itself when no project is in scope (an organization with no project yet).
 */
import type { DataPrivacySnapshot } from "@langwatch/data-privacy-contract";

import type { PrivacyAnchor } from "../model/privacy-anchor.ts";
import { dataPrivacyApi } from "./data-privacy-api.ts";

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
    // A rule written from either anchor lists on the organization page and cascades into every
    // project below it, and the typed mutations invalidate nothing on their own.
    invalidate: async () => {
      await Promise.all([
        utils.dataPrivacy.getOrganizationSnapshot.invalidate(),
        utils.dataPrivacy.getSnapshot.invalidate(),
      ]);
    },
  };
}
