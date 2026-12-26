/** @vitest-environment node
 * @see packages/egress/specs/egress-address-policy.feature
 */
import dns from "node:dns/promises";

import type * as observability from "@langwatch/observability";
import { type AgentInput, AgentRole } from "@langwatch/scenario";
import { encodeScenarioEgressPolicy } from "@langwatch/scenario-contract";
import { describe, expect, it, vi } from "vitest";

const line = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observability>();
  const createLogger: typeof actual.createLogger = (...args) =>
    Object.assign(actual.createLogger(...args), {
      debug: line,
      info: line,
      warn: line,
      error: line,
    });
  return { ...actual, createLogger };
});

import { HttpScenarioTargetChannel } from "../channels/http/http.scenario-target.channel.ts";
import { HttpSerializedHttpAgentChannel } from "../channels/http/http.serialized-http-agent.channel.ts";

const turn: AgentInput = {
  threadId: "thread_1",
  messages: [{ role: "user", content: "hello" }],
  newMessages: [{ role: "user", content: "hello" }],
  requestedRole: AgentRole.AGENT,
  scenarioState: {} as AgentInput["scenarioState"],
  scenarioConfig: {} as AgentInput["scenarioConfig"],
};

describe("given an HTTP agent whose host is a project secret", () => {
  describe("when the egress check refuses the address", () => {
    /** @scenario "A log line calls an outbound address by the name its caller gave" */
    it("names the address the same way in the check's line and the agent's", async () => {
      vi.spyOn(dns, "resolve").mockResolvedValue(["10.0.5.3"] as never);
      const agent = HttpSerializedHttpAgentChannel.create({
        config: {
          type: "http",
          agentId: "agent_1",
          url: "https://{{ secrets.HOOK_ID }}.example.net/hook",
          method: "POST",
          headers: [],
          secrets: { HOOK_ID: "Hook-zq7marka" },
        },
        httpPort: HttpScenarioTargetChannel.create({
          egressPolicy: encodeScenarioEgressPolicy({ blockLocal: true, allowedHosts: [] }),
          rejectUnauthorized: true,
        }),
      });

      await agent.call(turn).catch(() => undefined);

      const urls = line.mock.calls.map(([fields]) => fields.url);
      expect(urls).toEqual(["https://[redacted].example.net", "https://[redacted].example.net"]);
      expect(JSON.stringify(line.mock.calls)).not.toMatch(/zq7marka/i);
    });
  });
});
