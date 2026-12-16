/**
 * A member on no team: whom to ask, and the one press that tells their admins. The answer is a
 * toast; the page stays. Spec: modules/organization/specs/team-access-waiting.feature
 */

import { useOrganizationHost } from "../model/organization-host.ts";
import { api } from "./organization-api.ts";
import { useOrganizationToaster, useShowErrorToast } from "./organization-feedback.ts";

export function useTeamAccessRequest({ projectSlug }: { projectSlug?: string } = {}) {
  const host = useOrganizationHost();
  const toaster = useOrganizationToaster();
  const showErrorToast = useShowErrorToast();
  const organizationId = host.scope().organizationId ?? "";
  const contacts = api.seatRequest.teamAccessContacts.useQuery(
    { organizationId },
    { enabled: organizationId !== "" },
  );
  const request = api.seatRequest.requestTeamAccess.useMutation();

  const send = async () => {
    try {
      const { outcome } = await request.mutateAsync({
        organizationId,
        ...(projectSlug ? { projectSlug } : {}),
      });
      if (outcome === "sent") {
        toaster.create({
          title: "Access requested",
          description: "Your organization's admins were told by email.",
        });
      } else if (outcome === "already_sent") {
        toaster.create({
          title: "Already requested today",
          description: "Your organization's admins were told earlier today.",
        });
      } else if (outcome === "already_sent_without_project") {
        toaster.create({
          title: "Already requested today",
          description: `Your admins were told earlier today, but not about “${projectSlug}”. Ask one of the people listed here for it.`,
        });
      } else if (outcome === "pending") {
        toaster.create({
          title: "Your request is still sending",
          description: "Check back in a few minutes.",
        });
      } else {
        toaster.create({
          type: "error",
          title: "Couldn't send your request",
          description: "Ask one of the people listed here directly.",
        });
      }
    } catch (error) {
      showErrorToast({ error, fallbackTitle: "Couldn't send your request" });
    }
  };

  return {
    contacts: contacts.data,
    canRequest: organizationId !== "",
    isSending: request.isPending,
    send,
  };
}
