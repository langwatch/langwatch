import { PERMISSION_CATEGORIES } from "@langwatch/api-key-contract";
import { describe, expect, it } from "vitest";

import { restrictedCategoryAccess } from "../api-key-details.ts";

const gatewayWrite = PERMISSION_CATEGORIES.find((c) => c.key === "gateway")!.writePermissions;

const restrictedKey = (customRolePermissions: string[]) => ({
  permissionMode: "restricted",
  grants: [{ role: "CUSTOM", customRoleId: "role_1", customRolePermissions }],
});

describe("given a restricted key holding the models call grant", () => {
  describe("when the details view lists what it reaches", () => {
    /** @scenario "The LangWatch models permission reads as Can call" */
    it("says Can call for LangWatch models and Read and write for a category without a name for it", () => {
      const access = restrictedCategoryAccess({
        apiKey: restrictedKey(["models:call", ...gatewayWrite]),
      });

      expect(access.find((row) => row.label === "LangWatch models")?.access).toBe("Can call");
      expect(access.find((row) => row.label === "Gateway")?.access).toBe("Read and write");
    });
  });
});
