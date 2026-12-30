/**
 * @vitest-environment node
 * signup_card's events take the cards' own 90 days in the event log (ADR-228), not the tenant's.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import { buildSignUpCardPipeline } from "../sign-up-card.pipeline.ts";

const unused = async () => undefined;

describe("signup_card's event retention", () => {
  /** @scenario "A card's events expire from the event log with the cards, after 90 days" */
  it("stamps every card event with the cards' 90 days, whatever the tenant", async () => {
    const definition = buildSignUpCardPipeline({
      cards: { sync: unused, recordBlocked: unused, recordAccount: unused, recordJoined: unused },
    });
    expect(definition.metadata.aggregateType).toBe("signup_card");
    expect(await definition.retentionPolicyResolver?.resolve("platform")).toEqual({ traces: 90 });
  });
});
