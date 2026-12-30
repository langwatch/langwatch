/**
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { MemoryLwqlKeyMapConflictRepository } from "../../repositories/memory/memory.langwatch-ql-key-map-conflict.repository.ts";
import { LwqlKeyMapConflictClearTask } from "../lwql-key-map-conflict-clear.task.ts";

function taskOver(conflicts: MemoryLwqlKeyMapConflictRepository) {
  return LwqlKeyMapConflictClearTask.create({
    conflicts: { clearLwqlKeyMapConflict: (input) => conflicts.clear(input) },
  });
}
const signal = new AbortController().signal;

describe("LwqlKeyMapConflictClearTask", () => {
  describe("given two marked organisations", () => {
    /** @scenario "Clearing a conflict holds only once the foreign row is gone" */
    it("when one is named, then only its marker is gone", async () => {
      const conflicts = MemoryLwqlKeyMapConflictRepository.create();
      await conflicts.mark({ organizationId: "org-a" });
      await conflicts.mark({ organizationId: "org-b" });

      await taskOver(conflicts).run({ args: ["org-a"], signal });

      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual(["org-b"]);
    });
  });

  describe("given no organisation id", () => {
    it("when it runs, then it refuses with its usage and clears nothing", async () => {
      const conflicts = MemoryLwqlKeyMapConflictRepository.create();
      await conflicts.mark({ organizationId: "org-a" });

      await expect(taskOver(conflicts).run({ args: [], signal })).rejects.toThrow("Usage:");

      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual(["org-a"]);
    });
  });
});
