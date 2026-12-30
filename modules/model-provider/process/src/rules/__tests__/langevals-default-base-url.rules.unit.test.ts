/**
 * @vitest-environment node
 * @see specs/model-providers/mistral-provider.feature
 */
import { describe, expect, it } from "vitest";

import { withLangevalsDefaultBaseUrl } from "../langevals-engine-route.rules.ts";

describe("withLangevalsDefaultBaseUrl", () => {
  it("gives a Mistral model without a base URL the EU endpoint", () => {
    expect(
      withLangevalsDefaultBaseUrl({ parameters: { model: "mistral/mistral-5-nano" } }),
    ).toEqual({ model: "mistral/mistral-5-nano", api_base: "https://api.eu.mistral.ai/v1" });
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
    "leaves a model prefixed %s without a base URL, never an inherited member",
    (prefix) => {
      const parameters = { model: `${prefix}/judge` };

      expect(withLangevalsDefaultBaseUrl({ parameters })).toEqual(parameters);
    },
  );

  it("leaves parameters with no model as they were", () => {
    expect(withLangevalsDefaultBaseUrl({ parameters: { api_key: "k" } })).toEqual({ api_key: "k" });
  });
});
