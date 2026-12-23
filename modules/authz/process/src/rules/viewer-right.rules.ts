import { PERSONAL_PROJECTS_VIEW_PERMISSION } from "@langwatch/authorization";

const CUSTOM_ROLE_KEY_PREFIX = "custom:";

/** The custom role a grant's role key names; undefined for a built-in role, or none. */
export function extractCustomRoleId(roleKey: string | null | undefined): string | undefined {
  return roleKey?.startsWith(CUSTOM_ROLE_KEY_PREFIX)
    ? roleKey.slice(CUSTOM_ROLE_KEY_PREFIX.length)
    : undefined;
}

/** The role key a grant of this custom role carries. */
export function customRoleKey(roleId: string): string {
  return `${CUSTOM_ROLE_KEY_PREFIX}${roleId}`;
}

/** Whether a role's stored permissions let its holder look inside personal projects (ADR-272). */
export function carriesViewerRight(permissions: unknown): boolean {
  return Array.isArray(permissions) && permissions.includes(PERSONAL_PROJECTS_VIEW_PERMISSION);
}
