// Step two of a multi-organization CLI login: say what the login reaches, let the reader narrow
// it, then approve. Spec: specs/ai-gateway/governance/cli-login-organizations.feature.

import { Button, Stack, VStack } from "@langwatch/design-system/primitives";
import { CheckCircle2, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { ApiKeyHostApi, ApiKeyOrganization, CliLoginReach } from "../../model/api-key-host.ts";
import {
  governedOrganizations,
  homeOrganizationFor,
  joinNames,
  reachedNames,
  reachOrganizationsFrom,
  reachSummary,
  type ReachOrganization,
} from "../../model/cli-login-reach.ts";
import { CliLoginReachCard } from "../blocks/cli-login-reach-card.tsx";
import { CliLoginReachPicker } from "../blocks/cli-login-reach-picker.tsx";
import { StatusCard } from "../blocks/status-card.tsx";

/** What an approval sends, with the names the success line reads back. */
export type MultiOrganizationApproval = {
  reach: CliLoginReach;
  organizationId: string;
  organizations: ReachOrganization[];
};

export function CliMultiOrgApproval({
  organizations,
  currentUserId,
  preferredOrganizationId,
  management,
  isSubmitting,
  errorMessage,
  onApprove,
  denyButton,
}: {
  organizations: ApiKeyOrganization[];
  currentUserId: string | null;
  /** The organization the page is in; the login's home when it reaches it. */
  preferredOrganizationId: string | null;
  management: boolean;
  isSubmitting: boolean;
  /** Why the last approval was refused, shown under the actions. */
  errorMessage: string | null;
  onApprove: (approval: MultiOrganizationApproval) => void;
  denyButton: ReactNode;
}) {
  const [reach, setReach] = useState<CliLoginReach>({ kind: "all" });
  const [isEditing, setIsEditing] = useState(false);
  const reachable = reachOrganizationsFrom({ organizations, currentUserId });
  const homeOrganizationId = homeOrganizationFor({
    reach,
    organizations: reachable,
    preferredOrganizationId,
  });

  if (isEditing) {
    return (
      <CliLoginReachPicker
        organizations={governedOrganizations(reachable)}
        reach={reach}
        management={management}
        onCancel={() => setIsEditing(false)}
        onDone={(next) => {
          setReach(next);
          setIsEditing(false);
        }}
      />
    );
  }

  return (
    <VStack align="stretch" gap={6}>
      <CliLoginReachCard
        summary={reachSummary({ reach, organizations: reachable })}
        management={management}
        onChange={() => setIsEditing(true)}
      />
      <Stack direction={{ base: "column", sm: "row" }} gap={3}>
        <Button
          colorPalette="orange"
          flex={{ base: "none", sm: 1 }}
          loading={isSubmitting}
          disabled={!homeOrganizationId}
          onClick={() => {
            if (!homeOrganizationId) return;
            onApprove({ reach, organizationId: homeOrganizationId, organizations: reachable });
          }}
        >
          Approve
        </Button>
        {denyButton}
      </Stack>
      {errorMessage && (
        <StatusCard palette="red" icon={TriangleAlert} title="Approval failed">
          {errorMessage}
        </StatusCard>
      )}
    </VStack>
  );
}

/**
 * Sends the approval. The success line names the organizations the server answered, or the
 * picked projects, which the answer does not list.
 */
export async function sendMultiOrganizationApproval({
  host,
  userCode,
  approval,
}: {
  host: ApiKeyHostApi;
  userCode: string;
  approval: MultiOrganizationApproval;
}): Promise<{ outcome: "ok"; reachedNames: string[] } | { outcome: "failed"; message: string }> {
  const result = await host.approveDeviceCode({
    userCode,
    organizationId: approval.organizationId,
    reach: approval.reach,
  });
  if (result.outcome === "failed") return result;
  const answered = result.organizations?.map((organization) => organization.name) ?? [];
  const names =
    approval.reach.kind === "projects" || answered.length === 0
      ? reachedNames({ reach: approval.reach, organizations: approval.organizations })
      : answered;
  return { outcome: "ok", reachedNames: names };
}

/** The approved state: what the login reaches, and that the terminal takes it from here. */
export function MultiOrganizationLoginDone({ reachedNames: names }: { reachedNames: string[] }) {
  return (
    <StatusCard palette="green" icon={CheckCircle2} title="You're logged in">
      This login reaches {joinNames(names)}.
      <br />
      You can close this tab and go back to your terminal.
    </StatusCard>
  );
}
