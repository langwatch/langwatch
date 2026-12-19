/**
 * One access request on the approval page: the read, the passkey ceremony over exactly what the
 * page shows (the spend tick and typed name go into the signed challenge), and deny.
 */

import { signWithPasskey } from "@langwatch/browser-host/passkey";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import type { StaffAccessApprovalView } from "@langwatch/staff-access-contract";
import { useState } from "react";

import { withDecidedSession } from "../model/overview-updates.ts";
import { staffAccessApi } from "./staff-access-api.ts";

/** Refusals that mean the request moved on; the page rereads it to show where it is now. */
const MOVED_ON = new Set(["request_expired", "request_not_pending"]);

export function useApproval({ requestId }: { requestId: string }) {
  const utils = staffAccessApi.useUtils();
  const request = staffAccessApi.staffAccess.getApprovalRequest.useQuery(
    { requestId },
    { enabled: requestId !== "" },
  );
  const options = staffAccessApi.staffAccess.approvalOptions.useMutation();
  const approve = staffAccessApi.staffAccess.approve.useMutation();
  const deny = staffAccessApi.staffAccess.deny.useMutation();
  const [failure, setFailure] = useState<unknown>(null);
  const [signing, setSigning] = useState(false);

  /** The answer lands on this page and on the agents page's list, which may be cached. */
  const showDecision = async (view: StaffAccessApprovalView) => {
    utils.staffAccess.getApprovalRequest.setData({ requestId }, view);
    // A list read already on its way would put the request back as it was.
    await utils.staffAccess.overview.cancel();
    utils.staffAccess.overview.setData(
      void 0,
      (overview) => overview && withDecidedSession({ overview, decided: view }),
    );
  };

  const settle = async (error: unknown) => {
    setFailure(error);
    if (MOVED_ON.has(readHandledError(error)?.code ?? "")) await request.refetch();
  };

  const approveWithPasskey = async ({
    spendApproved,
    typedOrganizationName,
    typedAccountEmail,
  }: {
    spendApproved: boolean;
    typedOrganizationName: string | undefined;
    typedAccountEmail?: string | undefined;
  }) => {
    setFailure(null);
    setSigning(true);
    try {
      const choice = {
        requestId,
        spendApproved,
        ...(typedOrganizationName === undefined ? {} : { typedOrganizationName }),
        ...(typedAccountEmail === undefined ? {} : { typedAccountEmail }),
      };
      const assertionOptions = await options.mutateAsync(choice);
      const assertion = await signWithPasskey(assertionOptions);
      const view = await approve.mutateAsync({ ...choice, assertion });
      await showDecision(view);
    } catch (error) {
      await settle(error);
    } finally {
      setSigning(false);
    }
  };

  const denyRequest = async () => {
    setFailure(null);
    try {
      const view = await deny.mutateAsync({ requestId });
      await showDecision(view);
    } catch (error) {
      await settle(error);
    }
  };

  return {
    request,
    failure,
    signing,
    denying: deny.isPending,
    approveWithPasskey,
    denyRequest,
  };
}
