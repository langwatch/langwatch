/**
 * An automation reads what is inside a project, so no route that sets one up may ask for less than
 * a permission to: a closed personal project's owner alone holds those there.
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import type { TrpcProcedureRequest } from "@langwatch/api/trpc";
import { isKeptOnPersonalProject } from "@langwatch/authz-contract";
import { describe, expect, it } from "vitest";

import { createAutomationRest } from "../automation.rest.ts";
import { automationTrpcTransport } from "../automation.trpc.ts";
import { slackAutomationRest } from "../slack-trigger.rest.ts";

const SETTING_ONE_UP = new Set([
  "triggers:create",
  "triggers:update",
  "triggers:delete",
  "triggers:manage",
]);

/** What each procedure of one kind asks, by its dotted name; a mutation changes something. */
function askedInTheApp(
  kind: TrpcProcedureRequest<object>["member"]["kind"] = "mutation",
): Record<string, readonly string[]> {
  const asked: Record<string, readonly string[]> = {};
  const record = ({ procedure, member, access }: TrpcProcedureRequest<object>) => {
    if (member.kind !== kind) return;
    if (access.kind === "permission") asked[procedure] = [access.permission];
    else asked[procedure] = access.kind === "permission-all" ? access.permissions : [];
  };
  automationTrpcTransport.router({ procedure: record, router: (routes) => routes }, () => {
    throw new Error("no procedure runs while its declaration is read");
  });
  return asked;
}

/** The same for both REST families, by operation; a read sent as a POST sets nothing up. */
function askedByRest(): Record<string, readonly string[]> {
  const asked: Record<string, readonly string[]> = {};
  for (const transport of [createAutomationRest(), slackAutomationRest]) {
    for (const route of transport.router().routes) {
      const { method, operation, permission, permissions, auditExempt } = route;
      if (method.toUpperCase() === "GET" || auditExempt === "read sent as a POST") continue;
      asked[operation] = permissions ?? (permission ? [permission] : []);
    }
  }
  return asked;
}

describe("given every route that sets up an automation", () => {
  /** @scenario "PP58 Only the owner sets up an automation in a closed personal project" */
  it.each([
    { where: "the app", routes: askedInTheApp(), includes: "automation.create" },
    { where: "REST and Slack", routes: askedByRest(), includes: "postApiTriggerSlack" },
  ])("asks in $where for a permission to set one up", ({ routes, includes }) => {
    expect(Object.keys(routes)).toContain(includes);
    for (const [route, permissions] of Object.entries(routes)) {
      expect(
        permissions.some((permission) => SETTING_ONE_UP.has(permission)),
        route,
      ).toBe(true);
    }
  });
});

describe("given the routes that try an automation out", () => {
  /** @scenario "OH11 A test send and a preview ask for the permission to change an automation" */
  it("asks for the permission to change one, which a closed project gives its owner alone", () => {
    expect(askedInTheApp()["automation.testFireTemplate"]).toEqual(["triggers:update"]);
    expect(askedInTheApp("query")["automation.previewTriggerEmail"]).toEqual(["triggers:update"]);
    expect(askedInTheApp()["automation.previewMatchedEmail"]).toEqual(["triggers:update"]);
    expect(askedByRest().postApiTriggersByIdTestFire).toEqual(["triggers:update"]);
    expect(isKeptOnPersonalProject("triggers:update")).toBe(false);
  });
});
