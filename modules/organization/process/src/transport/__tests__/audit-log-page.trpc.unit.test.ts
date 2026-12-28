/**
 * @vitest-environment node
 *
 * `organization.getAuditLogs` through the runtime's own answer check, which drops what the
 * contract does not name. Spec: specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { bindTrpcMiddlewareContext, createTrpcRuntime } from "@langwatch/api/trpc";
import type { EnrichedAuditLog, OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { Temporal, toDate } from "@langwatch/time";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

import {
  organizationSessionPersonContext,
  organizationTrpcTransport,
} from "../organization.trpc.ts";

type TestContext = {
  actor: { id: string };
  person: { name: string | null; email: string | null } | null;
};

/** `Required`: a field added to the row must be added here, and then has to reach the answer. */
const look: Required<EnrichedAuditLog> = {
  id: "audit_1",
  createdAt: Temporal.Instant.from("2026-12-23T09:00:00Z"),
  userId: "user_ada",
  organizationId: "org_acme",
  projectId: null,
  action: "personal_project.view",
  payload: null,
  ipAddress: null,
  userAgent: null,
  error: null,
  args: null,
  user: { id: "user_ada", name: "Ada", email: "ada@acme.test" },
  project: null,
  projects: [
    { id: "project_olive", name: "Olive" },
    { id: "project_omar", name: "Omar" },
    { id: "project_gone", name: null },
  ],
  source: "platform",
  targetKind: null,
  targetId: null,
  targetName: null,
  before: null,
  after: null,
  actorUserId: null,
  actorUser: null,
  channel: "app",
  apiKeyId: null,
  staffAccess: null,
  detailsHidden: true,
  hasFailed: true,
};

const trpc = initTRPC.context<TestContext>().create();
const caller = createTrpcRuntime<TestContext>({
  root: trpc,
  procedure: trpc.procedure,
  members: trpcTestMembers<TestContext>({
    overrides: { entitlements: { holds: async () => true } },
  }),
})
  .mount(
    organizationTrpcTransport,
    () =>
      createApiFixture<OrganizationApi>({
        readAuditLogs: async () => ({ auditLogs: [look], totalCount: 1 }),
      }),
    {
      middlewareContext: [
        bindTrpcMiddlewareContext(organizationSessionPersonContext, (ctx) => ctx.person),
      ],
    },
  )
  .createCaller({ actor: { id: "user_ada" }, person: { name: "Ada", email: "ada@acme.test" } });

describe("given a look over three personal projects", () => {
  /** @scenario PP30c The audit log names whose right it was, and every project of a look */
  it("answers every field of the row, each project's name included", async () => {
    await expect(caller.getAuditLogs({ organizationId: "org_acme" })).resolves.toEqual({
      auditLogs: [{ ...look, createdAt: toDate(look.createdAt) }],
      totalCount: 1,
    });
  });
});
