/** The device code the CLI printed, looked up once the reader has a session. */

import { useEffect, useRef, useState } from "react";

import type {
  ApiKeyHostApi,
  ApiKeySessionStatus,
  CliCredentialType,
  CliDeviceClient,
  CliDeviceCodeLookup,
} from "../model/api-key-host.ts";

export type DeviceCodeLookupState =
  | { kind: "loading" }
  | {
      kind: "ready";
      userCode: string;
      status: string;
      expiresAt: number;
      credentialType: CliCredentialType;
      management: boolean;
      client: CliDeviceClient | null;
      multiOrganization: boolean;
      createdAt: number;
      requesterAddress: string | null;
      requesterCountry: string | null;
    }
  | { kind: "error"; message: string }
  | { kind: "expired"; client: CliDeviceClient | null };

function lookupStateFrom({
  result,
  userCode,
}: {
  result: CliDeviceCodeLookup;
  userCode: string;
}): DeviceCodeLookupState {
  switch (result.outcome) {
    case "expired":
      return { kind: "expired", client: result.client };
    case "unknown":
      return {
        kind: "error",
        message: `Code "${userCode}" was not recognised. It may have expired or already been used.`,
      };
    case "failed":
      return { kind: "error", message: result.message };
    case "pending":
      return {
        kind: "ready",
        userCode: result.userCode,
        status: result.status,
        expiresAt: result.expiresAt,
        credentialType: result.credentialType,
        management: result.management,
        client: result.client,
        multiOrganization: result.multiOrganization,
        createdAt: result.createdAt,
        requesterAddress: result.requesterAddress,
        requesterCountry: result.requesterCountry,
      };
  }
}

/** Starts over for every new code: the previous lookup belongs to the old one. */
export function useDeviceCodeLookup({
  host,
  sessionStatus,
  userCode,
  isApproved,
}: {
  host: ApiKeyHostApi;
  sessionStatus: ApiKeySessionStatus;
  userCode: string;
  /** This page has approved the code. */
  isApproved: boolean;
}): DeviceCodeLookupState {
  const [lookup, setLookup] = useState<DeviceCodeLookupState>({ kind: "loading" });

  // A ref, so that approving does not itself trigger another lookup.
  const approved = useRef(isApproved);
  approved.current = isApproved;

  useEffect(() => {
    setLookup({ kind: "loading" });
  }, [userCode]);

  useEffect(() => {
    if (sessionStatus !== "authenticated" || !userCode) return;
    let cancelled = false;
    void (async () => {
      const result = await host.lookupDeviceCode(userCode);
      if (cancelled) return;
      // The CLI's exchange deletes the code, so "unknown" after our approval means it was used.
      setLookup((previous) => {
        const isUsedUp =
          result.outcome === "unknown" &&
          approved.current &&
          previous.kind === "ready" &&
          previous.userCode === userCode;
        return isUsedUp ? previous : lookupStateFrom({ result, userCode });
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionStatus, userCode, host]);

  return lookup;
}
