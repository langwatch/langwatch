/**
 * The mail an approval sends the person who approved it.
 * @see specs/ai-governance/cli-onboarding/device-approval-requester.feature
 */
import { nowInstant } from "@langwatch/time";

import type { CliBrowserSession, CliDeviceFlowCollaborators } from "./cli-device-flow.service.ts";
import type { CliDeviceCodeRecord } from "./cli-device-session.service.ts";

/**
 * Tells the approver a device was signed in, with where its request came from and what it
 * reaches. Not awaited: the approval answers whether or not the mail goes out.
 */
export function tellApprover({
  flow,
  person,
  record,
  reaches,
  reachesLaterOrganizations = false,
}: {
  flow: CliDeviceFlowCollaborators;
  person: CliBrowserSession;
  record: CliDeviceCodeRecord;
  reaches: readonly string[];
  reachesLaterOrganizations?: boolean;
}): void {
  if (!person.email) return;

  void flow.noticeSignIn({
    email: person.email,
    client: record.client ?? null,
    credentialType: record.credential_type ?? "device_session",
    requester: {
      address: record.requester_address ?? null,
      country: record.requester_country ?? null,
    },
    approvedAtMs: nowInstant().epochMilliseconds,
    reaches,
    reachesLaterOrganizations,
  });
}

/** An organization's name for the notice; its id when the name cannot be read. */
export function organizationNameOf({
  flow,
  organizationId,
}: {
  flow: CliDeviceFlowCollaborators;
  organizationId: string;
}): Promise<string> {
  return flow
    .directory()
    .getOrganization(organizationId)
    .then((organization) => organization.name)
    .catch(() => organizationId);
}
