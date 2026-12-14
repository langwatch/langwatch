import { CREDITS_PURCHASED_EVENT_TYPE } from "@langwatch/enterprise-billing-contract";
import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { RecordCreditsPurchasedCommand } from "../billing-lifecycle.commands.ts";
import {
  RECORD_CREDITS_PURCHASED_COMMAND_TYPE,
  type RecordCreditsPurchasedCommandData,
} from "../billing-lifecycle.events.ts";

const data: RecordCreditsPurchasedCommandData = {
  tenantId: "org_acme",
  occurredAt: 1_797_000_000_000,
  organizationId: "org_acme",
  purchaseId: "credit_1",
  amountUsdCents: 2500,
  chargedAmountMinor: 2125,
  chargedCurrency: "EUR",
  purchasedByUserId: "user_ana",
};

const handled = () =>
  new RecordCreditsPurchasedCommand().handle({
    tenantId: createTenantId("org_acme"),
    aggregateId: "org_acme",
    type: RECORD_CREDITS_PURCHASED_COMMAND_TYPE,
    data,
  });

describe("RecordCreditsPurchasedCommand", () => {
  it("records the purchase as the credits_purchased fact on the organisation", () => {
    const [event] = handled();

    expect(event).toMatchObject({
      type: CREDITS_PURCHASED_EVENT_TYPE,
      aggregateId: "org_acme",
      occurredAt: data.occurredAt,
      data,
    });
  });

  it("keys a restated purchase the same, so a replayed checkout is one fact", () => {
    const [first] = handled();
    const [second] = handled();

    expect(first?.idempotencyKey).toBe("org_acme:credits_purchased:credit_1");
    expect(second?.idempotencyKey).toBe(first?.idempotencyKey);
  });
});
