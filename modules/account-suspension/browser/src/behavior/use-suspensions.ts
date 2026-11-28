/**
 * The suspensions page's reads and its one write: ask the server for a passkey challenge over
 * exactly the decision, sign it, and send it back; the list rereads after every decision.
 */

import type {
  AccountSuspensionDecided,
  AccountSuspensionDecision,
} from "@langwatch/account-suspension-contract";
import { signWithPasskey } from "@langwatch/browser-host/passkey";
import { useState } from "react";

import { accountSuspensionApi } from "./account-suspension-api.ts";

export function useSuspensions() {
  const overview = accountSuspensionApi.accountSuspension.overview.useQuery();
  const options = accountSuspensionApi.accountSuspension.decisionOptions.useMutation();
  const decide = accountSuspensionApi.accountSuspension.decide.useMutation();
  const [signing, setSigning] = useState(false);

  const signDecision = async (
    decision: AccountSuspensionDecision,
  ): Promise<AccountSuspensionDecided> => {
    setSigning(true);
    try {
      const ceremony = await options.mutateAsync(decision);
      const assertion = await signWithPasskey(ceremony.options);
      return await decide.mutateAsync({ ...decision, issuedAtMs: ceremony.issuedAtMs, assertion });
    } finally {
      setSigning(false);
      await overview.refetch();
    }
  };

  return { overview, signing, signDecision };
}

/** What a suspension would change, read once a person's id is entered. */
export function useSuspensionPreview({ userId }: { userId: string }) {
  return accountSuspensionApi.accountSuspension.preview.useQuery(
    { userId },
    { enabled: userId !== "" },
  );
}
