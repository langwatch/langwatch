/**
 * The credential check asks the same models route the gateway will call.
 * @see specs/model-providers/mistral-provider.feature
 */
import { describe, expect, it } from "vitest";

import {
  modelsEndpointUrl,
  providerDefaultBaseUrls,
} from "../model-provider-probe-targets.rules.ts";

describe("modelsEndpointUrl", () => {
  describe("when the provider is Mistral", () => {
    /** @scenario The credential check asks the models route the gateway will call */
    it("asks /v1/models under a bare-host base URL and the EU endpoint without one", () => {
      const defaultBaseUrl = providerDefaultBaseUrls.mistral ?? "";

      expect(
        modelsEndpointUrl({
          provider: "mistral",
          baseUrl: "https://mistral-proxy.internal",
          defaultBaseUrl,
        }),
      ).toBe("https://mistral-proxy.internal/v1/models");
      expect(
        modelsEndpointUrl({
          provider: "mistral",
          baseUrl: "https://mistral-proxy.internal/v1/",
          defaultBaseUrl,
        }),
      ).toBe("https://mistral-proxy.internal/v1/models");
      expect(modelsEndpointUrl({ provider: "mistral", baseUrl: "", defaultBaseUrl })).toBe(
        "https://api.eu.mistral.ai/v1/models",
      );
    });
  });
});
