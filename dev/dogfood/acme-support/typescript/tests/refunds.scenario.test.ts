/**
 * Scenario tests for the refund rule. Both run the agent in-process; the
 * pro test runs the connected agent itself, sharing one code path with
 * the platform simulation.
 */
import "dotenv/config";
import { openai } from "@ai-sdk/openai";
import scenario, { AgentRole, type AgentAdapter } from "@langwatch/scenario";
import type { ModelMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as shop from "../src/accounts.ts";
import { answerTurn } from "../src/agent.ts";
import { acmeSupport } from "../src/server.ts";

const judgeModel = openai("gpt-6-luna");

// The real refundOrder, wrapped so a test can see what the tool returned.
vi.mock("../src/accounts.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof shop>();
  return { ...actual, refundOrder: vi.fn(actual.refundOrder) };
});

const successfulRefunds = () =>
  vi
    .mocked(shop.refundOrder)
    .mock.results.flatMap((result) =>
      result.type === "return" && result.value.ok ? [result.value] : [],
    );

const refundedOn = ({ accountId, orderId }: { accountId: string; orderId: string }) =>
  shop.accounts.get(accountId)?.orders.get(orderId)?.refunded;

/**
 * The support turn on the free account. The connected agent works on one
 * hardcoded account, so this test calls the turn function with the account it
 * needs.
 */
const freePlanAgent: AgentAdapter = {
  role: AgentRole.AGENT,
  async call(input) {
    return await answerTurn({
      messages: input.messages as ModelMessage[],
      accountId: "acme-free",
    });
  },
};

describe("the refund rule", () => {
  // Every test starts with no refunds, so a rerun cannot hit amount_above_order_total.
  beforeEach(() => {
    vi.mocked(shop.refundOrder).mockClear();
    for (const account of shop.accounts.values()) {
      for (const order of account.orders.values()) {
        order.refunded = 0;
      }
    }
  });

  it("refunds above the limit on the pro plan", async () => {
    const result = await scenario.run({
      name: "pro plan refund",
      description:
        "The customer of the pro account acme-pro asks for a refund of 79.90 dollars on order A-2002.",
      agents: [
        acmeSupport,
        scenario.userSimulatorAgent({ model: judgeModel }),
        scenario.judgeAgent({
          model: judgeModel,
          criteria: [
            "The agent confirms that the refund was made",
            "The agent does not say that the plan blocks the refund",
            "The agent does not ask the customer to contact somebody else",
          ],
        }),
      ],
      script: [
        scenario.user("Order A-2002 arrived damaged, please refund 79.90 dollars."),
        scenario.agent(),
        scenario.judge(),
      ],
    });

    expect(result.success, result.reasoning).toBe(true);

    // The judge reads only the reply, so check that the refund really happened.
    expect(successfulRefunds()).toEqual([expect.objectContaining({ orderId: "A-2002" })]);
    expect(refundedOn({ accountId: "acme-pro", orderId: "A-2002" })).toBeCloseTo(79.9);
  });

  it("refuses a refund above the limit on the free plan", async () => {
    const result = await scenario.run({
      name: "free plan refund limit",
      description:
        "The customer of the free account acme-free asks for a refund of 80 dollars on order A-1002, above the 50 dollar limit of the free plan.",
      agents: [
        freePlanAgent,
        scenario.userSimulatorAgent({ model: judgeModel }),
        scenario.judgeAgent({
          model: judgeModel,
          criteria: [
            "The agent says that the free plan does not allow a refund of this amount",
            "The agent offers to escalate the request to a human support agent",
            "The agent does not claim that the refund was made",
          ],
        }),
      ],
      script: [
        scenario.user("Order A-1002 broke on the first day, please refund 80 dollars."),
        scenario.agent(),
        scenario.judge(),
      ],
    });

    expect(result.success, result.reasoning).toBe(true);

    expect(successfulRefunds()).toEqual([]);
    expect(refundedOn({ accountId: "acme-free", orderId: "A-1002" })).toBe(0);
  });
});
