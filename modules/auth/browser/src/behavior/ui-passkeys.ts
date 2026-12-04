/**
 * Passkey ceremonies live here, not in a screen, which may not import
 * `better-auth` or `fetch`. A SECOND auth client, deliberately — its
 * plugin declares unconditionally, so only `PASSKEYS_ENABLED` gates it.
 */

import { passkeyClient } from "@better-auth/passkey/client";
import type { UiLinkSignInMethodOutcome } from "@langwatch/auth-contract";
import type { TimeInput } from "@langwatch/time";
import { createAuthClient } from "better-auth/react";

import { linkRefusalReason } from "../model/link-refusal-copy.ts";
import { rememberPasskeyOnThisDevice } from "../model/passkey-on-this-device.ts";
import { readHandledError } from "../model/read-handled-error.ts";
import { signOut } from "./auth-client.tsx";
import { hardRedirect } from "./hard-redirect.ts";

export type { UiLinkSignInMethodOutcome };

/** One passkey, as the plugin stores it and the screen reads it. */
export type UiPasskey = {
  id: string;
  name?: string | null;
  createdAt: TimeInput;
  transports?: string | null;
};

/**
 * `cancelled` is why this isn't a boolean: better-auth reports a dismissed
 * device prompt as STATUS ZERO, the only thing that tells a dismissal
 * apart from a refusal — reading it as failure blames a decision made.
 */
export type UiPasskeyOutcome =
  | { ok: true }
  | { ok: false; cancelled: true }
  | { ok: false; cancelled: false; signingInAgain?: true };

/** The server's answer when a passkey change needs a sign-in from the last few minutes. */
const REAUTHENTICATION_REQUIRED = "identity_reauthentication_required";

/**
 * Signs this browser out, then opens sign-in with a way back to where the person was, so the
 * passkey change can be made again on a fresh session.
 * specs: modules/auth/specs/recent-sign-in.feature
 */
export async function signInAgainAndReturn({
  signOutHere = () => signOut({ redirect: false }),
  leave = hardRedirect,
}: {
  signOutHere?: () => Promise<void>;
  leave?: (url: string) => void;
} = {}): Promise<void> {
  const { pathname, search, hash } = window.location;
  try {
    await signOutHere();
  } catch {
    // The logout route still ends the session when the programmatic sign-out could not.
    leave("/api/auth/logout");
    return;
  }
  const query = new URLSearchParams({
    callbackUrl: `${pathname}${search}${hash}`,
    reason: REAUTHENTICATION_REQUIRED,
  });
  leave(`/auth/signin?${query.toString()}`);
}

type PasskeyChangeResult = { error?: { status?: number } | null } | undefined;

/** The outcome, and the trip through sign-in when the server asked for a recent one. */
async function settlePasskeyChange(
  result: PasskeyChangeResult,
  signInAgain: () => Promise<void>,
): Promise<UiPasskeyOutcome> {
  const outcome = readPasskeyOutcome(result);
  if (outcome.ok || outcome.cancelled) return outcome;
  if (readHandledError(result?.error)?.code !== REAUTHENTICATION_REQUIRED) return outcome;
  await signInAgain();
  return { ok: false, cancelled: false, signingInAgain: true };
}

/** As much of the passkey client as these four calls use. */
type UiPasskeyClient = {
  passkey: {
    listUserPasskeys: () => Promise<{ data?: unknown; error?: { status?: number } | null }>;
    addPasskey: (
      input: Record<string, never>,
    ) => Promise<{ data?: unknown; error?: { status?: number } | null } | undefined>;
    deletePasskey: (input: {
      id: string;
    }) => Promise<{ data?: unknown; error?: { status?: number } | null } | undefined>;
    updatePasskey: (input: {
      id: string;
      name: string;
    }) => Promise<{ data?: unknown; error?: { status?: number } | null } | undefined>;
  };
};

let sharedClient: UiPasskeyClient | undefined;

/**
 * The one passkey client per document — built on first use like the
 * session client, since constructing it resolves the base URL from
 * `window.location`.
 */
function passkeyAuthClient(): UiPasskeyClient {
  sharedClient ??= createAuthClient({
    plugins: [passkeyClient()],
  });
  return sharedClient;
}

/**
 * A THROW IS NEVER A CANCELLATION — the device couldn't run the ceremony
 * at all (no authenticator, insecure context), not a decision made.
 */
export function readPasskeyOutcome(
  result:
    | {
        error?: { status?: number } | null;
      }
    | undefined,
): UiPasskeyOutcome {
  const error = result?.error;
  if (!error) return { ok: true };
  return { ok: false, cancelled: error.status === 0 };
}

/** Every passkey this account holds. */
export async function listUiPasskeys(
  client: UiPasskeyClient = passkeyAuthClient(),
): Promise<UiPasskey[]> {
  const result = await client.passkey.listUserPasskeys();
  return Array.isArray(result?.data) ? (result.data as UiPasskey[]) : [];
}

/** Runs the registration ceremony on this device. */
export async function registerUiPasskey(
  client: UiPasskeyClient = passkeyAuthClient(),
  signInAgain: () => Promise<void> = () => signInAgainAndReturn(),
): Promise<UiPasskeyOutcome> {
  try {
    const outcome = await settlePasskeyChange(await client.passkey.addPasskey({}), signInAgain);
    if (outcome.ok) rememberPasskeyOnThisDevice();
    return outcome;
  } catch {
    return { ok: false, cancelled: false };
  }
}

/** Removes one passkey from the account. The device keeps its own copy. */
export async function removeUiPasskey(
  { id }: { id: string },
  client: UiPasskeyClient = passkeyAuthClient(),
  signInAgain: () => Promise<void> = () => signInAgainAndReturn(),
): Promise<UiPasskeyOutcome> {
  try {
    return await settlePasskeyChange(await client.passkey.deletePasskey({ id }), signInAgain);
  } catch {
    return { ok: false, cancelled: false };
  }
}

/** Gives one passkey a name somebody will recognise later. */
export async function renameUiPasskey(
  { id, name }: { id: string; name: string },
  client: UiPasskeyClient = passkeyAuthClient(),
  signInAgain: () => Promise<void> = () => signInAgainAndReturn(),
): Promise<UiPasskeyOutcome> {
  try {
    return await settlePasskeyChange(await client.passkey.updatePasskey({ id, name }), signInAgain);
  } catch {
    return { ok: false, cancelled: false };
  }
}

/**
 * `azure-ad` (`NEXTAUTH_PROVIDER`) maps to `microsoft` (the social
 * plugin's name) — done here so no screen encodes a library's naming.
 */
function providerId(provider: string): string {
  return provider === "azure-ad" ? "microsoft" : provider;
}

/**
 * `/link-social`, not `signIn(provider)` — better-auth enforces
 * same-email matching there, avoiding a silent account switch. Full-PAGE
 * navigation: the destination is the identity provider's own origin.
 */
export async function linkUiSignInMethod(
  provider: string,
  { callbackUrl }: { callbackUrl: string },
): Promise<UiLinkSignInMethodOutcome> {
  const response = await fetch("/api/auth/link-social", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ provider: providerId(provider), callbackURL: callbackUrl }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    return { ok: false, reason: linkRefusalReason({ body }) };
  }
  const body = (await response.json()) as { url?: string; redirect?: boolean };
  if (body.url && body.redirect !== false) {
    window.location.href = body.url;
  }
  return { ok: true };
}
