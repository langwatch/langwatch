/**
 * A refused personal project key is passed on to the project once per project in a process, so a
 * script that keeps sending with the old key never turns into a write per request.
 * @see modules/project/specs/legacy-key-refusal-notice.feature
 */
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ApiKeyLegacyRefusalService } from "../api-key-legacy-refusal.service.ts";

function service() {
  const marked: string[] = [];
  const refusals = ApiKeyLegacyRefusalService.create({
    projects: createApiFixture<ProjectApi>({
      markLegacyApiKeyRefused: async ({ projectId }) => void marked.push(projectId),
    }),
  });

  return { refusals, marked };
}

describe("given a project whose old key was refused in this process", () => {
  /** @scenario "A refusal is remembered once per project in a process" */
  it("asks the project module once, however often it is refused", async () => {
    const { refusals, marked } = service();

    await refusals.record({ projectId: "project-1" });
    await refusals.record({ projectId: "project-1" });
    await refusals.record({ projectId: "project-2" });

    expect(marked).toEqual(["project-1", "project-2"]);
  });

  it("asks again after a failed write, so one failure is not the last word", async () => {
    let fail = true;
    const marked: string[] = [];
    const refusals = ApiKeyLegacyRefusalService.create({
      projects: createApiFixture<ProjectApi>({
        markLegacyApiKeyRefused: async ({ projectId }) => {
          if (fail) throw new Error("database is down");
          marked.push(projectId);
        },
      }),
    });

    await expect(refusals.record({ projectId: "project-1" })).rejects.toThrow("database is down");
    fail = false;
    await refusals.record({ projectId: "project-1" });

    expect(marked).toEqual(["project-1"]);
  });
});
