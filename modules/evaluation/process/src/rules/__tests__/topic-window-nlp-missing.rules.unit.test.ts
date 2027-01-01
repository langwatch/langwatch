import { EvaluatorConfigError } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { topicWindowFailureReasonOf } from "../evaluation-topic-clustering.rules.ts";

describe("topicWindowFailureReasonOf", () => {
  describe("when the server runs without the NLP service", () => {
    /** @scenario "A topics evaluation on a server without the NLP service fails with the reason" */
    it("shows the refusal's own words, not a busy provider", () => {
      const refusal = new EvaluatorConfigError("The NLP service is needed for topic clustering.");

      expect(topicWindowFailureReasonOf(refusal)).toBe(
        "The NLP service is needed for topic clustering.",
      );
    });
  });
});
