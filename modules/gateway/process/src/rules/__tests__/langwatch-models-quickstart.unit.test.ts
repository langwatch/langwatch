/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import { LANGWATCH_MODELS_QUICKSTART_BODY } from "@langwatch/gateway-contract";
import { findLangWatchHostedModel } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { checkDecisionsWire } from "../langwatch-models-decisions-wire.rules.ts";

describe("given the quickstart request body", () => {
  /** @scenario "The quickstart body is accepted by the Decisions wire" */
  it("is accepted by the Decisions wire and names a model offered on the gateway", () => {
    const checked = checkDecisionsWire(LANGWATCH_MODELS_QUICKSTART_BODY);

    expect(checked.outcome).toBe("valid");
    expect(findLangWatchHostedModel(LANGWATCH_MODELS_QUICKSTART_BODY.model)?.offeredOnGateway).toBe(
      true,
    );
  });
});
