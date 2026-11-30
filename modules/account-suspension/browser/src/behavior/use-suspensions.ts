/**
 * The suspensions page's reads and its one write: ask the server for a passkey challenge over
 * exactly the decision, sign it, and send it back; the list rereads after every decision.
 */

import type {
  AccountSuspensionDecided,
  AccountSuspensionDecision,
  accountSuspensionTrpc,
} from "@langwatch/account-suspension-contract";
import { createModuleApi, type ContractApiMap, type ModuleApi } from "@langwatch/api/web";
import { signWithPasskey } from "@langwatch/browser-host/passkey";
import { useState } from "react";

type AccountSuspensionApiMap = ContractApiMap<typeof accountSuspensionTrpc>;

/** The account suspension procedures, from the contract; same transport and cache as the app. */
const accountSuspensionApi: ModuleApi<AccountSuspensionApiMap> =
  createModuleApi<AccountSuspensionApiMap>();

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
      try {
        await overview.refetch();
      } finally {
        setSigning(false);
      }
    }
  };

  return { overview, signing, signDecision };
}

/** What suspending each person would change, read once their ids are entered. */
export function useSuspensionPreview({ userIds }: { userIds: readonly string[] }) {
  return accountSuspensionApi.accountSuspension.preview.useQuery(
    { userIds: [...userIds] },
    { enabled: userIds.length > 0 },
  );
}
