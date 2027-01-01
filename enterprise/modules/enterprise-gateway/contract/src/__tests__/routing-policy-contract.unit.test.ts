// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { describe, expect, it } from "vitest";

import {
  hasModelDenyRule,
  issuedPersonalVirtualKeySchema,
  routingPolicySchema,
  toRoutingPolicyScopeType,
} from "../index.ts";

describe("enterprise gateway routing-policy and personal-key contracts", () => {
  it("keeps routing policies transport-safe", () => {
    const policy = routingPolicySchema.parse({
      id: "policy",
      organizationId: "organization",
      name: "Default",
      description: null,
      modelProviderIds: ["provider"],
      modelAliases: {},
      defaultModel: null,
      policyRules: {},
      isDefault: true,
      createdAtMs: 1,
      updatedAtMs: 2,
      createdById: "user",
      updatedById: "user",
      scopes: [{ scopeType: "ORGANIZATION", scopeId: "organization" }],
    });
    expect(JSON.parse(JSON.stringify(policy))).toEqual(policy);
    expect(toRoutingPolicyScopeType("project")).toBe("PROJECT");
  });

  /** @scenario "Only a rule that denies models counts as a model deny rule" */
  it.each([
    { holds: "a denied model", policyRules: { models: { deny: ["acme-model"] } }, expected: true },
    { holds: "an empty list", policyRules: { models: { deny: [] } }, expected: false },
    { holds: "an empty text", policyRules: { models: { deny: [""] } }, expected: false },
    { holds: "no list", policyRules: { models: { deny: "acme-model" } }, expected: false },
    {
      holds: "allowed models",
      policyRules: { models: { allow: ["acme-model"] } },
      expected: false,
    },
    { holds: "a denied tool", policyRules: { tools: { deny: ["acme-tool"] } }, expected: false },
    { holds: "no rules", policyRules: {}, expected: false },
  ])("answers $expected for a policy that holds $holds", ({ policyRules, expected }) => {
    expect(hasModelDenyRule({ policyRules })).toBe(expected);
  });

  it("round-trips issued personal keys through JSON", () => {
    const key = issuedPersonalVirtualKeySchema.parse({
      virtualKey: {
        id: "key",
        organizationId: "organization",
        name: "default",
        description: "Personal virtual key",
        displayPrefix: "vk-lw-test",
        status: "ACTIVE",
        principalUserId: "user",
        routingPolicyId: null,
        createdAtMs: 1,
        updatedAtMs: 1,
        lastUsedAtMs: null,
        scopes: [{ scopeType: "PROJECT", scopeId: "project" }],
      },
      secret: "secret",
      baseUrl: "https://gateway.example.com",
      routingPolicyId: null,
      id: "key",
      label: "default",
    });
    expect(JSON.parse(JSON.stringify(key))).toEqual(key);
  });
});
