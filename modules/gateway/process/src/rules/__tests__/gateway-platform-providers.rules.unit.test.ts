/**
 * @see modules/model-provider/specs/model-provider-eu-residency.feature
 */
import { describe, expect, it } from "vitest";

import { platformProviderRows } from "../gateway-platform-providers.rules.ts";

describe("platformProviderRows", () => {
  /** @scenario "The gateway row carries the pin beside the credential" */
  it("puts a pinned region in the row's keys beside the credential", () => {
    const [row] = platformProviderRows({
      organizationId: "org_1",
      chain: [
        {
          provider: "bedrock",
          credentialKey: "AWS_ACCESS_KEY_ID",
          credential: "AKIA",
          extraKeys: { AWS_REGION_NAME: "eu-central-1" },
        },
      ],
    });

    expect(row?.id).toBe("platform-bedrock");
    expect(row?.customKeys).toEqual({ AWS_ACCESS_KEY_ID: "AKIA", AWS_REGION_NAME: "eu-central-1" });
  });

  /** @scenario "The gateway row carries the pin beside the credential" */
  it("holds only the credential when the entry is not pinned", () => {
    const [row] = platformProviderRows({
      organizationId: "org_1",
      chain: [{ provider: "openai", credentialKey: "OPENAI_API_KEY", credential: "sk" }],
    });

    expect(row?.customKeys).toEqual({ OPENAI_API_KEY: "sk" });
  });
});
