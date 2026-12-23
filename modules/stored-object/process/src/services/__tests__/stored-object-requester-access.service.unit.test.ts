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
const KEY = { apiKeyId: "key-1", ownerUserId: "adam" };
const OLD_PROJECT_KEY = { apiKeyId: null, ownerUserId: null };
const PERMISSIONS = ["traces:view"] as const;

type Asked = { engine: unknown[]; closed: unknown[] };

function access({
  isPersonal = true,
  allows = false,
  isOverseerOn = false,
}: {
  isPersonal?: boolean;
  /** What the engine answers this key; an error is a look it could not record. */
  allows?: boolean | Error;
  isOverseerOn?: boolean;
}) {
  const asked: Asked = { engine: [], closed: [] };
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
      findClosedPersonalProjects: async (input) => {
        asked.closed.push(input);
        return new Set(isOverseerOn ? [] : input.projectIds);
      },
    }),
  );
  const isClosedTo = (requester: typeof KEY | typeof OLD_PROJECT_KEY) =>
    service.isClosedTo({ requester, projectId: PROJECT, permissions: PERMISSIONS });
  return { asked, isClosedTo };
}

describe("a file asked for with a key", () => {
  /** @scenario "PP10c With overseer access on, every key of the project reads its files" */
  it("is never refused in a shared project, and nothing is asked", async () => {
    const { asked, isClosedTo } = access({ isPersonal: false });

    await expect(isClosedTo(KEY)).resolves.toBe(false);
    expect(asked).toEqual({ engine: [], closed: [] });
  });

  /** @scenario "PP10b A file asked for by its id follows the rule for the key" */
  it("is open where the engine lets the key see inside", async () => {
    const { asked, isClosedTo } = access({ allows: true });

    await expect(isClosedTo(KEY)).resolves.toBe(false);
    expect(asked.engine).toEqual([
      { principal: { type: "apiKey", id: "key-1" }, permissions: PERMISSIONS, projectId: PROJECT },
    ]);
  });

  /** @scenario "PP10b A file asked for by its id follows the rule for the key" */
  it("is closed to every other key, an old project key included", async () => {
    const { isClosedTo } = access({});

    await expect(isClosedTo(KEY)).resolves.toBe(true);
    await expect(isClosedTo(OLD_PROJECT_KEY)).resolves.toBe(true);
  });

  /** @scenario "PP10c With overseer access on, every key of the project reads its files" */
  it("is open to every key with overseer access on, once the engine was asked", async () => {
    const { asked, isClosedTo } = access({ isOverseerOn: true });

    await expect(isClosedTo(KEY)).resolves.toBe(false);
    await expect(isClosedTo(OLD_PROJECT_KEY)).resolves.toBe(false);
    expect(asked.engine).toHaveLength(1);
  });

  /** @scenario "PP10d A file read that must be recorded is refused when it cannot be" */
  it("is refused when the engine refuses the look for want of a record", async () => {
    const { isClosedTo } = access({ allows: new PersonalProjectLookNotRecordedError() });

    await expect(isClosedTo(KEY)).rejects.toThrow(PersonalProjectLookNotRecordedError);
  });
});
