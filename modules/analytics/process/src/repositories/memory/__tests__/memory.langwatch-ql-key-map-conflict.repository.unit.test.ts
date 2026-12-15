import { describe, expect, it } from "vitest";

import { MemoryLwqlKeyMapConflictRepository } from "../memory.langwatch-ql-key-map-conflict.repository.ts";

describe("the memory key map conflict markers", () => {
  describe("given a marked organisation", () => {
    it("when it is marked again and cleared, then no marker remains", async () => {
      const markers = MemoryLwqlKeyMapConflictRepository.create();
      await markers.mark({ organizationId: "org-a" });
      await markers.mark({ organizationId: "org-a" });
      await expect(markers.findMarkedOrganizationIds()).resolves.toEqual(["org-a"]);

      await markers.clear({ organizationId: "org-a" });

      await expect(markers.findMarkedOrganizationIds()).resolves.toEqual([]);
    });
  });
});
