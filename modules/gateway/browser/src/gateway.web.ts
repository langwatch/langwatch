/**
 * What a browser installs when it installs gateway: the host its screens
 * read, and the drawers the address bar opens (`?drawer.open=<name>`),
 * under the names the product has always used.
 */

import { defineBrowserModule } from "@langwatch/browser";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { gatewayWebConfigSchema } from "@langwatch/gateway-contract";

export const gatewayWeb = defineBrowserModule("gateway")
  .withConfig({ gateway: gatewayWebConfigSchema }, ({ gateway }) => gateway)
  .withHosts({
    requires: ["GatewayHostApi"],
    mounts: { GatewayHostApi: { load: () => import("./behavior/gateway-host-mount.tsx") } },
  })
  .withScreens({
    "pages/gateway/virtual-keys": {
      requires: "virtualKeys:view",
      load: () => import("./ui/sections/gateway/gateway-virtual-keys.screen.tsx"),
    },
    "pages/gateway/virtual-keys/[id]": {
      requires: "virtualKeys:view",
      load: () => import("./ui/sections/gateway/gateway-virtual-key.screen.tsx"),
    },
    "pages/gateway/budgets": {
      requires: "gatewayBudgets:view",
      load: () => import("./ui/sections/gateway/gateway-budgets.screen.tsx"),
    },
    "pages/gateway/budgets/[id]": {
      requires: "gatewayBudgets:view",
      load: () => import("./ui/sections/gateway/gateway-budget.screen.tsx"),
    },
    "pages/gateway/routing-policies": {
      requires: "routingPolicies:view",
      flags: [FrontendFlags.release_ui_ai_governance_enabled],
      load: () => import("./ui/sections/gateway/gateway-routing-policies.screen.tsx"),
    },
    "pages/gateway/usage": {
      requires: "gatewayUsage:view",
      load: () => import("./ui/sections/gateway/gateway-usage.screen.tsx"),
    },
    "pages/gateway/cache-rules": {
      requires: "gatewayCacheRules:view",
      load: () => import("./ui/sections/gateway/gateway-cache-rules.screen.tsx"),
    },
    "pages/gateway/guardrails": {
      requires: "gatewayGuardrails:view",
      load: () => import("./ui/sections/gateway/gateway-guardrails.screen.tsx"),
    },
    "pages/gateway/billing-events": {
      requires: "gatewayUsage:view",
      load: () => import("./ui/sections/gateway/gateway-billing-events.screen.tsx"),
    },
    "pages/gateway/models": {
      requires: "gatewayUsage:view",
      flags: [FrontendFlags.release_ui_models_enabled],
      load: () =>
        import("./features/langwatch-models/ui/sections/langwatch-models-overview.screen.tsx"),
    },
    "pages/gateway/models/playground": {
      requires: "gatewayUsage:view",
      flags: [FrontendFlags.release_ui_models_enabled],
      load: () =>
        import("./features/langwatch-models/ui/sections/langwatch-models-playground.screen.tsx"),
    },
    "pages/gateway/models/usage": {
      requires: "gatewayUsage:view",
      flags: [FrontendFlags.release_ui_models_enabled],
      load: () =>
        import("./features/langwatch-models/ui/sections/langwatch-models-usage.screen.tsx"),
    },
    "pages/gateway/webhooks": {
      load: () => import("./ui/sections/gateway/gateway-webhooks.screen.tsx"),
    },
  })
  .withDrawers({
    routingPolicy: {
      load: async () => ({
        default: (await import("./features/routing-policies/ui/sections/routing-policy-drawer.tsx"))
          .RoutingPolicyDrawer,
      }),
    },
    gatewayGuardrail: {
      load: async () => ({
        default: (await import("./ui/sections/gateway/gateway-guardrails.screen.tsx"))
          .GuardrailDrawer,
      }),
    },
  });
