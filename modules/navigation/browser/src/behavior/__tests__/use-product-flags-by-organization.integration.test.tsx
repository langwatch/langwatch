/**
 * @vitest-environment jsdom
 * Spec: modules/navigation/specs/models-product.feature
 */

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const flagReads = vi.hoisted(() => ({
  enabledByFlag: {} as Record<string, Record<string, boolean>>,
}));

vi.mock("../navigation-api.ts", () => ({
  navigationApi: {
    featureFlag: {
      isEnabledForEachOrganization: {
        useQuery: ({ flag }: { flag: string }) => ({
          data: { enabledByOrganizationId: flagReads.enabledByFlag[flag] ?? {} },
          isLoading: false,
        }),
      },
    },
  },
}));

import { useProductFlagsByOrganization } from "../use-product-flags-by-organization.ts";

describe("useProductFlagsByOrganization", () => {
  beforeEach(() => {
    flagReads.enabledByFlag = {
      release_ui_models_enabled: { org_on: true, org_off: false },
    };
  });

  describe("when only one of two organizations has the Models flag", () => {
    /** @scenario Switching to an organization without the flag does not land on Models */
    it("lists Models for that organization and not for the other", () => {
      const { result } = renderHook(() =>
        useProductFlagsByOrganization({ organizationIds: ["org_on", "org_off"], enabled: true }),
      );

      expect(result.current.reachableProductsIn("org_on")).toContain("models");
      expect(result.current.reachableProductsIn("org_off")).not.toContain("models");
    });
  });
});
