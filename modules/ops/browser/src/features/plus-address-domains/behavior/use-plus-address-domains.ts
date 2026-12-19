/**
 * The section's read, organization's `plusAddressDomains.find`, and its one write: ask the ops
 * door for a passkey challenge over exactly the change, sign it, send it back, then reread.
 */
import { signWithPasskey } from "@langwatch/browser-host/passkey";
import type {
  PlusAddressDomainDecision,
  PlusAddressDomainsChanged,
} from "@langwatch/organization-contract";
import { useState } from "react";

import { api } from "../../../behavior/ops-api.ts";

export function usePlusAddressDomains() {
  const list = api.plusAddressDomains.find.useQuery();
  const options = api.opsPlusAddressDomains.options.useMutation();
  const decide = api.opsPlusAddressDomains.decide.useMutation();
  const [signing, setSigning] = useState(false);

  /** @throws {PasskeyCancelledError} when the prompt was closed, or the server's refusal */
  const signChange = async (
    decision: PlusAddressDomainDecision,
  ): Promise<PlusAddressDomainsChanged> => {
    setSigning(true);
    try {
      const ceremony = await options.mutateAsync(decision);
      const assertion = await signWithPasskey(ceremony.options);
      return await decide.mutateAsync({
        ...decision,
        issuedAtMs: ceremony.issuedAtMs,
        nonce: ceremony.nonce,
        assertion,
      });
    } finally {
      try {
        await list.refetch();
      } finally {
        setSigning(false);
      }
    }
  };

  return { list, signing, signChange };
}
