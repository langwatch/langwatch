/**
 * `/api/data-privacy`: the organization's privacy rules for an organization key. Each write
 * asks the permission of the tier it writes, at that target, as the settings page does.
 * Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */
import { permissionBy } from "@langwatch/api/access";
import { defineRestRouter, MANAGEMENT_API_VERSION } from "@langwatch/api/rest";
import {
  DataPrivacyApi,
  dataPrivacyPolicySchema,
  dataPrivacyRestProjectParamsSchema,
  dataPrivacyRestPutRuleSchema,
  dataPrivacyRestRemovedSchema,
  dataPrivacyRestRuleListSchema,
  dataPrivacyRestRuleTargetSchema,
  resolvedDataPrivacySchema,
} from "@langwatch/data-privacy-contract";

/** Organization and department rules are the organization's; team and project rules their own. */
const WRITE_ON_SCOPE = permissionBy({
  field: "scope.scopeType",
  map: {
    ORGANIZATION: "organization:manage",
    DEPARTMENT: "organization:manage",
    TEAM: { permission: "team:manage", tier: "team", field: "scope.scopeId" },
    PROJECT: { permission: "project:manage", tier: "project", field: "scope.scopeId" },
  },
});

export const dataPrivacyRest = defineRestRouter(DataPrivacyApi)
  .withNamespace("data-privacy")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("organization")

  .get("/rules", "listDataPrivacyRules")
  .withPermission("organization:manage")
  .withOutput(dataPrivacyRestRuleListSchema)
  .withDocs({
    tags: ["Data Privacy"],
    description:
      "List every data privacy rule the organization stores, at the organization, department, team and project scopes.",
  })
  .handle(async ({ app, scope }) => ({
    rules: await app.listOrganizationRules({ organizationId: scope.id }),
  }))

  .put("/rules", "putDataPrivacyRule")
  .keepsRecords()
  .withInput(dataPrivacyRestPutRuleSchema)
  .withPermission(WRITE_ON_SCOPE)
  .withOutput(dataPrivacyPolicySchema)
  .withDocs({
    tags: ["Data Privacy"],
    description:
      "Write the rule at one target of the organization. A target is a scope plus personalOnly: an organization or department holds a shared rule and a separate personal-only rule for personal projects, and the write replaces only the rule with the same scope and personalOnly value. An organization or department rule needs organization:manage, a team rule team:manage on that team, a project rule project:manage on that project. A control the rule leaves out is inherited from the next rule in the cascade. A key cannot add an API key to an audience.",
    errors: [
      {
        status: 402,
        description:
          "Self-hosted, the organization has no rule that hides names or places yet, and the first one needs an Enterprise license (`pii_names_license_required`)",
      },
    ],
  })
  .withAudit("management.data-privacy.put-rule")
  .handle(async ({ app, input, scope }) =>
    app.setOrganizationScopeRule({
      organizationId: scope.id,
      scope: input.scope,
      personalOnly: input.personalOnly,
      config: input.config,
      userId: null,
    }),
  )

  .delete("/rules", "deleteDataPrivacyRule")
  .withInput(dataPrivacyRestRuleTargetSchema)
  .withPermission(WRITE_ON_SCOPE)
  .withOutput(dataPrivacyRestRemovedSchema)
  .withDocs({
    tags: ["Data Privacy"],
    description:
      "Remove the rule with this scope and personalOnly value. The policy is then resolved again from the remaining rules: removing an organization's personal-only rule leaves its shared rule in force on personal projects. Asks the same permission as writing that rule.",
  })
  .withAudit("management.data-privacy.delete-rule")
  .withoutConfirmation("Langy keys are project keys and never reach the organization credential")
  .handle(async ({ app, input, scope }) => {
    await app.removeOrganizationScopeRule({
      organizationId: scope.id,
      scope: input.scope,
      personalOnly: input.personalOnly,
      userId: null,
    });

    return { success: true as const };
  })

  .get("/projects/:projectId/effective", "getDataPrivacyEffectivePolicy")
  .withPermission("project:view", { at: "route", param: "projectId" })
  .withParams(dataPrivacyRestProjectParamsSchema)
  .withOutput(resolvedDataPrivacySchema)
  .withDocs({
    tags: ["Data Privacy"],
    description:
      "The policy in force on one project after the cascade: project, department, team, organization, then the platform default, each control resolved on its own.",
  })
  .handle(async ({ app, input }) => app.getResolvedForProject({ projectId: input.projectId }))
  .build();
