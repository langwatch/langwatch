import { describe, expect, expectTypeOf, it } from "vitest";

import {
  FEATURE_NAMES,
  type ModuleName,
  type PublicNamespace,
  publicNamespace,
  publicNamespaceFromUnknown,
} from "../src/module-namespace.ts";

const EXPECTED_PUBLIC_NAMESPACES = {
  "account-suspension": "account-suspensions",
  agent: "agents",
  analytics: "analytics",
  annotation: "annotations",
  "api-key": "api-keys",
  auth: "auth",
  authz: "authz",
  automation: "automations",
  "coding-agent": "coding-agents",
  dashboard: "dashboards",
  "data-privacy": "data-privacy",
  "data-retention": "data-retention",
  dataset: "datasets",
  entitlement: "entitlements",
  evaluation: "evaluations",
  evaluator: "evaluators",
  experiment: "experiments",
  "feature-flag": "feature-flags",
  gateway: "gateways",
  github: "github",
  "hosted-mcp": "hosted-mcps",
  identity: "identities",
  insight: "insights",
  "instant-eval": "instant-evals",
  "instant-eval-judge": "instant-eval-judges",
  integration: "integrations",
  langy: "langy",
  log: "logs",
  metric: "metrics",
  "model-provider": "model-providers",
  monitor: "monitors",
  navigation: "navigations",
  notification: "notifications",
  onboarding: "onboardings",
  ops: "ops",
  "platform-health": "platform-healths",
  organization: "organizations",
  presence: "presence",
  project: "projects",
  prompt: "prompts",
  role: "roles",
  rum: "rum",
  "sample-agents": "sample-agents",
  scenario: "scenarios",
  secret: "secrets",
  share: "shares",
  "stored-object": "stored-objects",
  suite: "suites",
  topic: "topics",
  trace: "traces",
  user: "users",
  workflow: "workflows",
  "audit-log": "audit-logs",
  billing: "billing",
  connect: "connect",
  digest: "digests",
  "enterprise-gateway": "enterprise-gateway",
  "enterprise-ops": "enterprise-ops",
  governance: "governance",
  licensing: "licensing",
  nurturing: "nurturing",
  "managed-provider": "managed-providers",
  saas: "saas",
  scim: "scim",
  "demo-data": "demo-data",
  slack: "slack",
  sso: "sso",
  "staff-access": "staff-accesses",
  webhook: "webhooks",
} as const satisfies { [F in ModuleName]: PublicNamespace<F> };

describe("feature namespaces", () => {
  it("contains every catalogue owner", () => {
    expect(FEATURE_NAMES).toHaveLength(Object.keys(EXPECTED_PUBLIC_NAMESPACES).length);
    for (const feature of FEATURE_NAMES) {
      expect(publicNamespace(feature)).toBe(EXPECTED_PUBLIC_NAMESPACES[feature]);
    }
  });

  it("rejects unknown runtime names", () => {
    expect(() => publicNamespaceFromUnknown("unknown-feature")).toThrow("Unknown feature name");
  });

  it("keeps literal namespace types", () => {
    expectTypeOf(publicNamespace("annotation")).toEqualTypeOf<"annotations">();
    expectTypeOf<PublicNamespace<"api-key">>().toEqualTypeOf<"api-keys">();
    expectTypeOf<PublicNamespace<"identity">>().toEqualTypeOf<"identities">();
    expectTypeOf<ModuleName>().toEqualTypeOf<(typeof FEATURE_NAMES)[number]>();
  });
});
