/**
 * Archiving, restoring or erasing traces somebody chose takes seeing them (ADR-272).
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { PermissionDeniedError } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { TraceErasureRequestReader } from "../../repositories/trace-erasure-request.repository.ts";
import type { TraceRemovalRepository } from "../../repositories/trace-removal.repository.ts";
import type { TraceErasureRecoveryService } from "../trace-erasure-recovery.service.ts";
import { TraceErasureService } from "../trace-erasure.service.ts";
import { TraceRemovalCommandsService } from "../trace-removal-commands.service.ts";
import { TraceRemovalService } from "../trace-removal.service.ts";

const chosen = { projectId: "project-olive", traceIds: ["trace-1"], callerUserId: "adam" };

/** Both services over stores that fail when reached, so a refusal that comes late shows. */
function removalServices() {
  const asked: unknown[] = [];
  const authz = createApiFixture<AuthzApi>({
    authorizeContentPermission: async (question) => {
      asked.push(question);
      throw new PermissionDeniedError({
        permission: question.permission,
        scope: { type: "project", id: question.projectId },
        denialReason: "personal-project-private",
      });
    },
  });
  const removals = createApiFixture<TraceRemovalRepository>({}, "removals");
  const users = { getProfiles: async () => [] };
  const commands = TraceRemovalCommandsService.create({ role: "api" });
  return {
    asked,
    removal: TraceRemovalService.create({
      authz,
      removals,
      retention: { getRetentionDays: async () => 90 },
      users,
      commands,
    }),
    erasure: TraceErasureService.create({
      authz,
      removals,
      requests: createApiFixture<TraceErasureRequestReader>({}, "requests"),
      projects: createApiFixture<ProjectApi>({}, "projects"),
      users,
      commands,
      recovery: createApiFixture<Pick<TraceErasureRecoveryService, "retryFailedChunks">>(),
    }),
  };
}

describe("given a person who may remove traces and may not see them", () => {
  /** @scenario "PP56 Running a closed personal project never touches what is inside" */
  it("refuses archiving, restoring and erasing chosen traces before anything is read", async () => {
    const { asked, removal, erasure } = removalServices();

    await expect(removal.archiveTraces(chosen)).rejects.toThrow(PermissionDeniedError);
    await expect(removal.restoreTraces(chosen)).rejects.toThrow(PermissionDeniedError);
    await expect(erasure.requestTraceErasure({ ...chosen, source: "drawer" })).rejects.toThrow(
      PermissionDeniedError,
    );
    expect(asked).toEqual(
      Array.from({ length: 3 }, () => ({
        principal: { type: "user", id: "adam" },
        projectId: "project-olive",
        permission: "traces:view",
      })),
    );
  });
});
