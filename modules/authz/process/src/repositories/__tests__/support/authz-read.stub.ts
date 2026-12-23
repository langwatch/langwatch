import { type Mock, type Mocked, vi } from "vitest";

import type { AuthzReadRepository } from "../../authz-read.repository.ts";

/**
 * Every port method as a mock. Spelled as a mapped type over the interface
 * so the defaults below are CHECKED against it: a method added to
 * AuthzReadRepository with no default here fails typecheck.
 */
type ReaderStub = { [K in keyof AuthzReadRepository]: Mock };

/**
 * A read repository whose every method resolves empty - no membership, bindings, share links or
 * owner - but for teams, which are shared ones: a scope nothing answers for counts as personal.
 */
export function makeReader(
  overrides: Partial<AuthzReadRepository> = {},
): Mocked<AuthzReadRepository> {
  const base: ReaderStub = {
    findOrganizationMembership: vi.fn().mockResolvedValue(null),
    findActiveAdministratorIds: vi.fn().mockResolvedValue([]),
    findActiveMemberIds: vi.fn().mockResolvedValue([]),
    findUserBindings: vi.fn().mockResolvedValue([]),
    findGroupBindings: vi.fn().mockResolvedValue([]),
    findApiKeyBindings: vi.fn().mockResolvedValue([]),
    findApiKeyOwner: vi.fn().mockResolvedValue(null),
    findApiKeyName: vi.fn().mockResolvedValue(null),
    findNewestAuditRowAt: vi.fn().mockResolvedValue(null),
    findCustomRolePermissions: vi.fn().mockResolvedValue([]),
    findShareLinks: vi.fn().mockResolvedValue([]),
    findProjectLineage: vi.fn().mockResolvedValue(null),
    findProjectLineages: vi.fn().mockResolvedValue(new Map()),
    findPersonalProjects: vi.fn().mockResolvedValue([]),
    findProjectOwnerships: vi.fn().mockResolvedValue([]),
    findPersonalTeams: vi.fn().mockResolvedValue([]),
    findTeamOrganization: vi.fn().mockResolvedValue({ organizationId: "org-1", isPersonal: false }),
    findLiveSharedReads: vi.fn().mockResolvedValue([]),
  };
  return { ...base, ...overrides } as Mocked<AuthzReadRepository>;
}
