/**
 * Who is here and what they may do — BOTH ANSWER
 * SYNCHRONOUSLY AND FAIL CLOSED: a permission that flickers open while
 * loading is a permission that leaked. Where they stand is scope's (§10.1).
 */

import type { UiAuthClient } from "@langwatch/auth-contract";
import {
  isRegistryPermission,
  permissionSatisfiedBy,
  refusedOnAggregate,
} from "@langwatch/authorization";
import { useUiAddress } from "@langwatch/browser-host/address";
import type { UiActor } from "@langwatch/browser-host/capabilities";
import { UiSession } from "@langwatch/browser-host/capabilities";
import { uiLeaveTo } from "@langwatch/browser-host/navigation";
import type {
  UiActiveScopeReading,
  UiSessionReading,
  UiSessionSnapshot,
} from "@langwatch/browser-host/session";
import { setUiStorageReader } from "@langwatch/browser-host/storage";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useLayoutEffect } from "react";

import {
  keepAnsweredReaderOnFailedReread,
  readUiActor,
  signOutUi,
  uiAuthClient,
  UI_SESSION_QUERY_KEY,
  type UiSessionReading as UiSessionResponse,
} from "./ui-session-client";
import {
  useUiEffectivePermissions,
  type UiEffectivePermissionsRead,
  type UiFeatureApiTransport,
} from "./ui-session-queries";
import { useRefreshUiSession } from "./ui-session-refresh";

/** The screen a visitor with no session is sent to. */
export const UI_SIGN_IN_PATH = "/auth/signin";

/**
 * Where a visitor goes once the session read has answered — null means stay.
 */
export function uiSignedOutDeparture({
  actor,
  isAnswered,
  isPublicRoute,
  isOnline,
  isApiUnreachable,
  address,
}: {
  actor: UiActor | null;
  isAnswered: boolean;
  isPublicRoute: boolean;
  isOnline: boolean;
  /** Nothing answered, so nobody said this reader is signed out. */
  isApiUnreachable: boolean;
  address: string;
}): string | null {
  if (!isAnswered || actor !== null || isPublicRoute || !isOnline) return null;
  if (isApiUnreachable) return null;
  return uiSignInDepartureTo(address);
}

function uiSignInDepartureTo(address: string): string {
  return `${UI_SIGN_IN_PATH}?callbackUrl=${encodeURIComponent(address)}`;
}

export type BrowserUiSessionState = {
  /** Absent where nothing can re-read the session, as in a recorded test. */
  readonly refresh?: () => Promise<void>;
} & (
  | { readonly snapshot: UiSessionSnapshot }
  | {
      readonly actor: UiActor | null;
      readonly permissions: ReadonlySet<string> | undefined;
      readonly settled: boolean;
    }
);

/** The port over one render's worth of answers. */
export class BrowserUiSession extends UiSession {
  static create(state: BrowserUiSessionState): BrowserUiSession {
    return new BrowserUiSession(state);
  }

  private constructor(private readonly state: BrowserUiSessionState) {
    super();
  }

  currentUser(): UiActor | null {
    if ("snapshot" in this.state) return this.state.snapshot.session.user;
    return this.state.actor;
  }

  /**
   * Whether the caller holds a permission — applies the one hierarchy
   * rule the engine applies (`<resource>:manage` satisfies narrower
   * actions) through the engine's own helper, so the two can't drift.
   */
  hasPermission(permission: string): boolean {
    if ("snapshot" in this.state) return this.state.snapshot.permissions.can(permission);
    const granted = this.state.permissions;
    if (!granted) return false;
    return permissionSatisfiedBy({ granted, requested: permission });
  }

  /** The active scope's one grant read answers, as on main (scope knot Q2). */
  override hasOrganizationPermission(permission: string): boolean {
    if ("snapshot" in this.state) {
      return this.state.snapshot.permissions.canInOrganization(permission);
    }
    return super.hasOrganizationPermission(permission);
  }

  isSettled(): boolean {
    if ("snapshot" in this.state) {
      const { session, scope, permissions } = this.state.snapshot;
      return session.status !== "loading" && scope.status !== "loading" && !permissions.isLoading;
    }
    return this.state.settled;
  }

  override snapshot(): UiSessionSnapshot {
    if (!("snapshot" in this.state)) return super.snapshot();
    return this.state.snapshot;
  }

  override refresh(): Promise<void> {
    if (!this.state.refresh) return super.refresh();
    return this.state.refresh();
  }

  /** Auth owns sign-out, so every screen with the control asks this port for it. */
  override signOut(): Promise<void> {
    return signOutUi();
  }
}

/**
 * Who is here, and nothing else — the first of the composition's four calls.
 * A failed read is never "signed out": the shell's reconnecting screen holds
 * the reader and reads again. Only an answer of "nobody" sends them to sign in.
 */
export function useUiSessionReading({
  isPublicRoute,
  authClient,
  carryFirstTouch,
}: {
  /** Whether this address renders without a session — the scope host service reads it. */
  isPublicRoute: boolean;
  /** The deployment's own client unless a test answers with a recorded session. */
  authClient?: UiAuthClient;
  /** Onboarding's first touch added to a path; the sign-in's callbackUrl carries it onward. */
  carryFirstTouch?: (path: string) => string;
}): UiSessionReading {
  const address = useUiAddress();

  const queryClient = useQueryClient();
  const session = useQuery({
    queryKey: UI_SESSION_QUERY_KEY,
    queryFn: async () =>
      keepAnsweredReaderOnFailedReread({
        reading: await readUiActor(authClient ?? uiAuthClient()),
        previous: queryClient.getQueryData<UiSessionResponse>(UI_SESSION_QUERY_KEY),
      }),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const actor = session.data?.actor ?? null;
  const isAnswered = session.isSuccess && session.data.unreachable !== true;

  // Remembered preferences are the answered reader's own; before paint, so none flash.
  useLayoutEffect(() => {
    if (isAnswered) setUiStorageReader(actor?.id);
  }, [isAnswered, actor?.id]);

  const departure = uiSignedOutDeparture({
    actor,
    isAnswered: session.isSuccess,
    isPublicRoute,
    isOnline: navigator.onLine,
    isApiUnreachable: session.data?.unreachable === true,
    address,
  });

  useEffect(() => {
    if (departure === null) return;
    // Carried here, not at render: by now the outermost provider has captured the landing.
    const carried = carryFirstTouch?.(address) ?? address;
    uiLeaveTo(carried === address ? departure : uiSignInDepartureTo(carried));
  }, [departure, address, carryFirstTouch]);

  return readSession(session);
}

/**
 * Install with `createUiApplication({ features: { session: … } })`. Takes the
 * scope READING, never the scope port: the port's nulls read the same while
 * resolving as when genuinely unscoped, so a guard would open mid-resolution.
 */
export function useBrowserUiSession({
  transport,
  session,
  scope,
  isPublicRoute,
}: {
  transport: UiFeatureApiTransport;
  session: UiSessionReading;
  scope: UiActiveScopeReading;
  /** The address renders without a session: no grant is read, none is held. */
  isPublicRoute: boolean;
}): BrowserUiSession {
  const userId = session.user?.id;
  const projectId = scope.project?.id;
  const organizationId = scope.organization?.id;

  const permissions = useUiEffectivePermissions({
    transport,
    projectId,
    organizationId,
    userId,
    isPublicRoute,
  });

  const refresh = useRefreshUiSession();

  const snapshot: UiSessionSnapshot = {
    session,
    scope,
    permissions: isPublicRoute
      ? NO_PERMISSIONS_ON_A_PUBLIC_PAGE
      : readPermissions(scope, permissions),
  };

  return BrowserUiSession.create({ snapshot, refresh });
}

/**
 * A public page (the shared trace) holds no permission, signed in or not, as on
 * main: a cached grant for the shared project must not answer there either.
 */
const NO_PERMISSIONS_ON_A_PUBLIC_PAGE: UiSessionSnapshot["permissions"] = {
  status: "ready",
  isLoading: false,
  can: () => false,
  canInOrganization: () => false,
};

function readSession(query: UseQueryResult<UiSessionResponse>): UiSessionReading {
  if (query.isLoading) return { status: "loading", user: null };
  if (query.data?.unreachable) return { status: "offline", user: null };
  if (query.isError) return { status: "error", user: null };
  const actor = query.data?.actor;
  if (actor) return { status: "authenticated", user: actor };
  return { status: "anonymous", user: null };
}

/**
 * One grant read answers both: organization permissions also hold its organization set, so a
 * member with no project grant keeps the organization floor. A project write on an aggregate is
 * refused (ADR-177 decision 8).
 */
function readPermissions(
  scope: UiActiveScopeReading,
  grantRead: UseQueryResult<UiEffectivePermissionsRead>,
): UiSessionSnapshot["permissions"] {
  const status = permissionStatus(scope.status, grantRead);
  const read = grantRead.isError ? undefined : grantRead.data;
  const grants = new Set(read?.permissions);
  const organizationGrants = new Set([...grants, ...(read?.organizationPermissions ?? [])]);
  const canInOrganization = (requested: string) =>
    scope.status === "ready" && permissionSatisfiedBy({ granted: organizationGrants, requested });
  const can = (requested: string) =>
    scope.status === "ready" &&
    permissionSatisfiedBy({ granted: grants, requested }) &&
    !(
      isRegistryPermission(requested) &&
      refusedOnAggregate({ kind: scope.project?.kind, permission: requested })
    );
  return { status, isLoading: status === "loading", can, canInOrganization };
}

function permissionStatus(
  scopeStatus: UiActiveScopeReading["status"],
  grantRead: UseQueryResult<UiEffectivePermissionsRead>,
): UiSessionSnapshot["permissions"]["status"] {
  if (scopeStatus !== "ready") return scopeStatus;
  if (grantRead.isLoading) return "loading";
  if (grantRead.isError) return "unavailable";
  return "ready";
}
