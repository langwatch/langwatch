import type { UiActor } from "./capabilities.ts";
import { useUiHostServices } from "./capabilities.ts";

export type UiSessionStatus = "loading" | "authenticated" | "anonymous" | "offline" | "error";

export type UiScopeStatus = "loading" | "ready" | "unavailable";

export type UiSessionScopeOrganization = Readonly<{ id: string; name?: string }>;
export type UiSessionScopeTeam = Readonly<{
  id: string;
  name?: string;
  /** Whether the team is one member's personal workspace, when the scope has read it. */
  isPersonal?: boolean;
}>;
export type UiSessionScopeProject = Readonly<{
  id: string;
  slug: string;
  name: string;
  /** The project's kind (`application`, `aggregate`, ...), when the scope has read it. */
  kind?: string;
  /** A Mustache template turning a `user_id` into a link, when the project set one. */
  userLinkTemplate?: string | null;
}>;

export type UiSessionReading =
  | Readonly<{
      status: "authenticated";
      user: UiActor;
    }>
  | Readonly<{
      status: Exclude<UiSessionStatus, "authenticated">;
      user: null;
    }>;

export type UiActiveScopeReading = Readonly<{
  status: UiScopeStatus;
  organization: UiSessionScopeOrganization | undefined;
  team: UiSessionScopeTeam | undefined;
  project: UiSessionScopeProject | undefined;
}>;

export type UiPermissionsReading = Readonly<{
  status: "loading" | "ready" | "unavailable";
  isLoading: boolean;
  can(permission: string): boolean;
  canInOrganization(permission: string): boolean;
}>;

export type UiSessionSnapshot = Readonly<{
  session: UiSessionReading;
  scope: UiActiveScopeReading;
  permissions: UiPermissionsReading;
}>;

/** Reads the session snapshot the application's one host service publisher resolved. */
export function useSession(): UiSessionReading {
  return useUiSessionSnapshot().session;
}

/** Reads the active scope from the application's one host service publisher. */
export function useActiveScope(): UiActiveScopeReading {
  return useUiSessionSnapshot().scope;
}

function useUiSessionSnapshot(): UiSessionSnapshot {
  const { session } = useUiHostServices();
  return session.snapshot();
}
