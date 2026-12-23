/**
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import {
  type AuthzApi,
  PersonalProjectLookNotRecordedError,
  type AuthzScopeRef,
} from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { StoredObjectRequesterAccessService } from "../stored-object-requester-access.service.ts";

const PROJECT = "project-olive";
const OLIVES_KEY = { apiKeyId: "key-olive", ownerUserId: "olive" };
const ADAMS_KEY = { apiKeyId: "key-adam", ownerUserId: "adam" };
const OLD_PROJECT_KEY = { apiKeyId: null, ownerUserId: null };
const PERMISSIONS = ["traces:view"] as const;

type Requester = Readonly<{ apiKeyId: string | null; ownerUserId: string | null }>;
type Asked = { engine: unknown[]; closed: unknown[]; looks: unknown[] };

function access({
  isPersonal = true,
  allows = false,
  isOverseerOn = false,
  lookFails = false,
}: {
  isPersonal?: boolean;
  /** What the engine answers this key for these permissions; an error is a look not recorded. */
  allows?: boolean | Error;
  isOverseerOn?: boolean;
  lookFails?: boolean;
}) {
  const asked: Asked = { engine: [], closed: [], looks: [] };
  const scope: AuthzScopeRef = {
    type: "project",
    id: PROJECT,
    teamId: "team-1",
    organizationId: "org-1",
    isPersonal,
  };
  const service = StoredObjectRequesterAccessService.create(
    createApiFixture<AuthzApi>({
      getScope: async () => scope,
      canAnyByIds: async (input) => {
        asked.engine.push(input);
        if (allows instanceof Error) throw allows;
        return { allowed: allows, organizationRole: null };
      },
      // As authz answers with no permission named: the owner's own key passes whatever it lists,
      // an overseer's while overseer access is on, and a caller that names nobody never does.
      findClosedPersonalProjects: async (input) => {
        asked.closed.push(input);
        const askerId = "id" in input.asker ? input.asker.id : null;
        const isLetIn =
          askerId === OLIVES_KEY.apiKeyId || (isOverseerOn && askerId === ADAMS_KEY.apiKeyId);
        return new Set(isLetIn ? [] : input.projectIds);
      },
      recordPersonalProjectLooks: async (input) => {
        if (lookFails) throw new PersonalProjectLookNotRecordedError();
        asked.looks.push(input);
      },
    }),
  );
  const isClosedTo = (requester: Requester) =>
    service.isClosedTo({ requester, projectId: PROJECT, permissions: PERMISSIONS });
  return { asked, isClosedTo };
}

describe("a file asked for with a key", () => {
  /** @scenario "PP10c With overseer access on, an overseer's own key reads its files and no other does" */
  it("is never refused in a shared project, and nothing is asked", async () => {
    const { asked, isClosedTo } = access({ isPersonal: false });

    await expect(isClosedTo(ADAMS_KEY)).resolves.toBe(false);
    expect(asked).toEqual({ engine: [], closed: [], looks: [] });
  });

  /** @scenario "PP10b A file asked for by its id follows the rule for the key" */
  it("is open where the engine lets the key see inside, and records no second look", async () => {
    const { asked, isClosedTo } = access({ allows: true });

    await expect(isClosedTo(ADAMS_KEY)).resolves.toBe(false);
    expect(asked.engine).toEqual([
      {
        principal: { type: "apiKey", id: "key-adam" },
        permissions: PERMISSIONS,
        projectId: PROJECT,
      },
    ]);
    expect(asked.looks).toEqual([]);
  });

  /** @scenario "PP10b A file asked for by its id follows the rule for the key" */
  it("is open to the owner's own key that does not list traces:view", async () => {
    const { asked, isClosedTo } = access({ allows: false });

    await expect(isClosedTo(OLIVES_KEY)).resolves.toBe(false);
    expect(asked.closed).toEqual([
      {
        organizationId: "org-1",
        projectIds: [PROJECT],
        asker: { type: "apiKey", id: "key-olive" },
      },
    ]);
  });

  /** @scenario "PP10b A file asked for by its id follows the rule for the key" */
  it("is closed to every other key, an old project key included, and records nothing", async () => {
    const { asked, isClosedTo } = access({});

    await expect(isClosedTo(ADAMS_KEY)).resolves.toBe(true);
    await expect(isClosedTo(OLD_PROJECT_KEY)).resolves.toBe(true);
    expect(asked.looks).toEqual([]);
  });

  /** @scenario "PP10c With overseer access on, an overseer's own key reads its files and no other does" */
  it("records the look of an admin's key the engine refused for that permission", async () => {
    const { asked, isClosedTo } = access({ allows: false, isOverseerOn: true });

    await expect(isClosedTo(ADAMS_KEY)).resolves.toBe(false);
    expect(asked.looks).toEqual([
      {
        organizationId: "org-1",
        projectIds: [PROJECT],
        principal: { type: "apiKey", id: "key-adam" },
        permission: "project:view",
        impersonatorId: null,
      },
    ]);
  });

  /** @scenario "PP10c With overseer access on, an overseer's own key reads its files and no other does" */
  it("stays closed to a key that names nobody with overseer access on", async () => {
    const { asked, isClosedTo } = access({ isOverseerOn: true });

    await expect(isClosedTo(OLD_PROJECT_KEY)).resolves.toBe(true);
    expect(asked.engine).toEqual([]);
    expect(asked.closed).toEqual([expect.objectContaining({ asker: { type: "anonymous" } })]);
    expect(asked.looks).toEqual([]);
  });

  /** @scenario "PP10d A file read that must be recorded is refused when it cannot be" */
  it("is refused when the look cannot be recorded, whichever question let the key in", async () => {
    const byEngine = access({ allows: new PersonalProjectLookNotRecordedError() });
    const byWhoseItIs = access({ isOverseerOn: true, lookFails: true });

    for (const { isClosedTo } of [byEngine, byWhoseItIs]) {
      await expect(isClosedTo(ADAMS_KEY)).rejects.toThrow(PersonalProjectLookNotRecordedError);
    }
  });
});
