/**
 * @vitest-environment node
 * A message preview holds trace text, so the audit trail keeps no row of it.
 * Spec: modules/automation/specs/trigger-match-preview.feature
 */
import { SessionReader } from "@langwatch/api/hosting";
import { bindTrpcMiddlewareContext, TrpcHost } from "@langwatch/api/trpc";
import type { AutomationApi } from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { testAuthorizeDefaults } from "@langwatch/test-harness/trpc-members";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it } from "vitest";

import { automationCallerEmailContext, automationTrpcTransport } from "../automation.trpc.ts";
import { triggerRow } from "./automation-rest-redaction.fixture.ts";

/** The automation procedures over a host whose audit trail is kept in `actions`. */
function auditedHost() {
  const actions: string[] = [];
  const host = TrpcHost.create({
    sessions: SessionReader.create({ verify: async () => ({ userId: "user-1" }) }),
    authz: {
      ...testAuthorizeDefaults,
      getDecision: async () => ({ permitted: true, organizationRole: null }),
      getProjectAnyDecision: async () => ({ permitted: true, organizationRole: null }),
      checkScopeLineage: async () => ({ kind: "consistent" }),
    },
    audit: { record: ({ action }) => void actions.push(action) },
  });
  const app = createApiFixture<AutomationApi>({
    previewTriggerEmail: async () => ({
      subject: "Refunds",
      html: "<p>Refund</p>",
      usedDefault: true,
      missingVariables: [],
      errors: [],
    }),
    setAutomationActive: async ({ triggerId, active }) =>
      triggerRow({ id: triggerId, action: "SEND_EMAIL", active }),
  });
  host.mount(automationTrpcTransport, () => app, {
    middlewareBindings: [bindTrpcMiddlewareContext(automationCallerEmailContext, () => null)],
  });
  const post = async (procedure: string, input: object) => {
    const request = new Request(`http://api.test/api/trpc/automation.${procedure}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const response = await fetchRequestHandler({
      endpoint: "/api/trpc",
      req: request,
      router: host.router,
      createContext: () => host.context({ request }),
    });
    return response.status;
  };
  return { actions, post };
}

describe("given the automation procedures over a host with an audit trail", () => {
  /** @scenario "A message preview leaves no trace text in the audit log" */
  it("writes no row for an email preview, and one for a change", async () => {
    const { actions, post } = auditedHost();

    const previewed = await post("previewMatchedEmail", {
      projectId: "project-1",
      trigger: { name: "Refunds", alertType: null },
      draft: {},
      matches: [{ traceId: "trace-1", input: "I want my money back", output: "Refund started" }],
    });
    expect(previewed).toBe(200);
    expect(actions).toEqual([]);

    const switched = await post("toggleTrigger", {
      projectId: "project-1",
      triggerId: "trigger-1",
      active: true,
    });
    expect(switched).toBe(200);
    expect(actions).toEqual(["automation.toggleTrigger"]);
  });
});
