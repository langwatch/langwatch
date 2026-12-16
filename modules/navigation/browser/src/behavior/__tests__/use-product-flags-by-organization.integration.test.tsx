/**
 * @vitest-environment jsdom
 * Spec: modules/navigation/specs/models-product.feature
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport } from "@langwatch/browser/testing-transport";
import { renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { describe, expect, it } from "vitest";

import { navigationApi } from "../navigation-api.ts";
import { useProductFlagsByOrganization } from "../use-product-flags-by-organization.ts";

const ENABLED_BY_FLAG: Readonly<Record<string, Record<string, boolean>>> = {
  release_ui_models_enabled: { org_on: true, org_off: false },
};

/** The real hooks over a network that answers each flag read from the table above. */
const transport = answeringUiTransport(async ({ path, input }) => {
  if (path !== "featureFlag.isEnabledForEachOrganization") {
    throw new Error(`${path} is not answered in this test`);
  }
  const { flag } = input as { flag: string };
  return { enabledByOrganizationId: ENABLED_BY_FLAG[flag] ?? {} };
});

function Network({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => createUiQueryClient({ onMutationError: () => void 0 }));
  return (
    <navigationApi.Provider client={transport} queryClient={queryClient}>
      {children}
    </navigationApi.Provider>
  );
}

describe("useProductFlagsByOrganization", () => {
  describe("when only one of two organizations has the Models flag", () => {
    /** @scenario Switching to an organization without the flag does not land on Models */
    it("lists Models for that organization and not for the other", async () => {
      const { result } = renderHook(
        () =>
          useProductFlagsByOrganization({ organizationIds: ["org_on", "org_off"], enabled: true }),
        { wrapper: Network },
      );

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(result.current.reachableProductsIn("org_on")).toContain("models"));
      expect(result.current.reachableProductsIn("org_off")).not.toContain("models");
    });
  });
});
