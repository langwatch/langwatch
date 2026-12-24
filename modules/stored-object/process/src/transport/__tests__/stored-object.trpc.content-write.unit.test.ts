/**
 * An upload from the app is held to seeing inside the project, over the mounted procedures.
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { SessionReader } from "@langwatch/api/hosting";
import { TrpcHost } from "@langwatch/api/trpc";
import { PermissionDeniedError } from "@langwatch/authorization";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { testAuthorizeDefaults } from "@langwatch/test-harness/trpc-members";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it } from "vitest";

import { storedObjectTrpcTransport } from "../stored-object.trpc.ts";

const PROJECT = "project_1";
const PERMITTED = { permitted: true, organizationRole: null };

/** Posts one upload mutation as a person the door admits; the app refuses to let them inside. */
async function refusedAt({ procedure, input }: { procedure: string; input: object }) {
  const asked: unknown[] = [];
  const reached: string[] = [];
  const host = TrpcHost.create({
    sessions: SessionReader.create({ verify: async () => ({ userId: "adam" }) }),
    authz: {
      ...testAuthorizeDefaults,
      getDecision: async () => PERMITTED,
      getProjectAnyDecision: async () => PERMITTED,
      checkScopeLineage: async () => ({ kind: "consistent" }),
    },
  });
  const reach = (name: string) => async () => {
    reached.push(name);
    throw new Error(`${name} was reached`);
  };
  host.mount(storedObjectTrpcTransport, () =>
    createApiFixture<StoredObjectApi>({
      authorizeContentWrite: async (question) => {
        asked.push(question);
        throw new PermissionDeniedError({
          permission: "project:view",
          scope: { type: "project", id: question.projectId },
          denialReason: "personal-project-private",
        });
      },
      createUpload: reach("createUpload"),
      confirmUpload: reach("confirmUpload"),
    }),
  );
  const request = new Request(`http://api.test${TrpcHost.path}/storedObjects.${procedure}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const response = await fetchRequestHandler({
    endpoint: TrpcHost.path,
    req: request,
    router: host.router,
    createContext: () => host.context({ request }),
  });

  return { status: response.status, asked, reached };
}

describe("given a person who runs a project and may not see inside it", () => {
  /** @scenario "PP56 Running a closed personal project never touches what is inside" */
  it.each([
    {
      procedure: "createUpload",
      input: {
        projectId: PROJECT,
        purpose: "dataset_attachment",
        filename: "heron.png",
        mediaType: "image/png",
        byteLength: 4,
      },
    },
    { procedure: "confirmUpload", input: { projectId: PROJECT, objectId: "so_1" } },
  ])("refuses $procedure before anything is stored", async (call) => {
    const { status, asked, reached } = await refusedAt(call);

    expect(status).toBe(403);
    expect(asked).toEqual([
      { projectId: PROJECT, requester: { apiKeyId: null, ownerUserId: "adam" } },
    ]);
    expect(reached).toEqual([]);
  });
});
