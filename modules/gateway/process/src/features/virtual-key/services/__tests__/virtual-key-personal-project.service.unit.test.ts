/**
 * @vitest-environment node
 * Who may send the calls of a personal project's gateway key somewhere else.
 * Spec: specs/ai-gateway/governance/personal-project-readers.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import { virtualKeyConfigSchema } from "@langwatch/gateway-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { virtualKeyRow } from "../../../../app/__tests__/gateway-virtual-key.fixture.ts";
import type { VirtualKeyDestinationChanges } from "../../../../rules/virtual-key-redirect.rules.ts";
import type { VirtualKeyActor } from "../virtual-key-authorization.service.ts";
import { VirtualKeyPersonalProjectService } from "../virtual-key-personal-project.service.ts";

const OLIVES = "project-olive";
const OLIVES_TEAM = "team-olive";
const SHOP_TEAM = "team-shop";
const NOBODYS = "project-nobody";
const SHOP = "project-shop";
/** Whom authz passes as the owner, overseer access on or off: Hugo's grant where none is clear. */
const LET_IN: Record<string, readonly string[]> = {
  [OLIVES]: ["olive", "key-olive"],
  [OLIVES_TEAM]: ["olive", "key-olive"],
  [NOBODYS]: ["hugo"],
};
const REFUSED = { code: "personal_project_gateway_key_owner_only", httpStatus: 403 };

const person = (id: string): VirtualKeyActor => ({ kind: "session", session: { user: { id } } });
const key = (apiKeyId: string): VirtualKeyActor => ({
  kind: "apiKey",
  apiKeyId,
  userId: "olive",
  organizationId: "organization_1",
});

const service = VirtualKeyPersonalProjectService.create(
  createApiFixture<AuthzApi>({
    passesOwnerOnlyRule: async ({ asker, scope }) => {
      const askerId = asker && "id" in asker ? asker.id : "";
      return LET_IN[scope.id]?.includes(askerId) !== false;
    },
  }),
);

const keyOf = (projectId: string) => ({
  ...virtualKeyRow(),
  traceProjectId: projectId,
  scopes: [{ scopeType: "PROJECT" as const, scopeId: projectId }],
  config: virtualKeyConfigSchema.parse({
    providersAllowed: ["provider-a", "provider-b"],
    guardrailAttachments: [{ direction: "pre", guardrailIds: ["guard-a"] }],
  }),
});

/** A key scoped to a team and traced to a shared project, so its team alone says whose it is. */
const teamKeyOf = (teamId: string) => ({
  ...keyOf("project-tools"),
  scopes: [{ scopeType: "TEAM" as const, scopeId: teamId }],
});
const LEGACY_KEY: VirtualKeyActor = { kind: "legacyProjectKey", projectId: OLIVES };

const REDIRECTS: readonly (readonly [string, VirtualKeyDestinationChanges])[] = [
  ["its trace project", { traceProjectId: SHOP }],
  ["its trace project, worked out again", { traceProjectId: null }],
  ["its scopes", { scopes: [{ scopeType: "PROJECT", scopeId: SHOP }] }],
  ["its routing policy", { routingPolicyId: "policy-1", routingMode: "POLICY" }],
  ["its routing mode", { routingMode: "FALLBACK_ALL" }],
  ["its own provider credential", { setsProviderCredential: true }],
  ["its providers", { config: { providersAllowed: ["provider-c"] } }],
  ["how many providers it tries", { config: { fallback: { maxAttempts: 1 } } }],
  ["its guardrails", { config: { guardrailAttachments: [] } }],
  ["its use of LangWatch models", { config: { langwatchModels: true } }],
];

describe("given the gateway key of a personal project", () => {
  // Authz's owner rule never asks the switch, so each answer holds with overseer access on or off.
  describe("when somebody changes where its calls go", () => {
    /** @scenario "PP08 Only its owner sends a personal project's gateway key elsewhere" */
    /** @scenario "PP08d With overseer access on, still only its owner sends the key elsewhere" */
    it.each(REDIRECTS)("refuses everyone but the owner to change %s", async (_part, changes) => {
      const existing = keyOf(OLIVES);
      const others = [
        person("adam"),
        person("ada"),
        key("key-adam-made-for-olive"),
        { kind: "legacyProjectKey", projectId: OLIVES } as const,
      ];

      for (const actor of others) {
        await expect(service.assertMayRedirect({ actor, existing, changes })).rejects.toMatchObject(
          REFUSED,
        );
      }
      for (const actor of [person("olive"), key("key-olive")]) {
        await expect(
          service.assertMayRedirect({ actor, existing, changes }),
        ).resolves.toBeUndefined();
      }
    });

    /** @scenario "PP08e A gateway key scoped to a personal team follows the same rule" */
    it.each(REDIRECTS)("refuses it for a key scoped to a personal team: %s", async (_, changes) => {
      const existing = teamKeyOf(OLIVES_TEAM);

      for (const actor of [person("adam"), person("ada"), LEGACY_KEY]) {
        await expect(service.assertMayRedirect({ actor, existing, changes })).rejects.toMatchObject(
          REFUSED,
        );
      }
      for (const actor of [person("olive"), key("key-olive")]) {
        await expect(
          service.assertMayRedirect({ actor, existing, changes }),
        ).resolves.toBeUndefined();
      }
      await expect(
        service.assertMayRedirect({
          actor: person("adam"),
          existing: teamKeyOf(SHOP_TEAM),
          changes,
        }),
      ).resolves.toBeUndefined();
    });

    /** @scenario "PP08b Where the owner is not clear, a grant on the project decides" */
    it("lets only the holder of a grant on it change it where the owner is not clear", async () => {
      const redirect = (who: string) =>
        service.assertMayRedirect({
          actor: person(who),
          existing: keyOf(NOBODYS),
          changes: { traceProjectId: SHOP },
        });

      for (const who of ["adam", "ada"]) await expect(redirect(who)).rejects.toMatchObject(REFUSED);
      await expect(redirect("hugo")).resolves.toBeUndefined();
    });

    /** @scenario "PP08c An admin still names, limits and stops the key" */
    it("lets an admin send back where it goes unchanged, with new limits", async () => {
      const existing = keyOf(OLIVES);

      await expect(
        service.assertMayRedirect({
          actor: person("adam"),
          existing,
          changes: {
            scopes: existing.scopes,
            traceProjectId: OLIVES,
            routingPolicyId: null,
            routingMode: "NONE",
            config: {
              providersAllowed: ["provider-b", "provider-a"],
              rateLimits: { rpm: 5, tpm: null, rpd: null },
            },
          },
        }),
      ).resolves.toBeUndefined();
    });

    /** @scenario "PP08c An admin still names, limits and stops the key" */
    it("leaves the keys of a shared project alone", async () => {
      await expect(
        service.assertMayRedirect({
          actor: person("adam"),
          existing: keyOf(SHOP),
          changes: { routingMode: "FALLBACK_ALL" },
        }),
      ).resolves.toBeUndefined();
    });
  });
});
