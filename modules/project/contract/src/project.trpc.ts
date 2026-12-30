/**
 * Every `project.*` procedure, declared once. The names are the browser's
 * cache keys, so they are the wire names the screens have always called.
 * Spec: modules/project/specs/project-service.feature.
 */
import { defineTrpcContract } from "@langwatch/module";

import {
  projectAggregateMemberCandidatesInputSchema,
  projectArchiveByIdInputSchema,
  projectCreateInputSchema,
  projectLegacyKeysInputSchema,
  projectPersonalPrivacyInputSchema,
  projectScopeSchema,
  projectUpdateAggregateRuleInputSchema,
  projectUpdateInputSchema,
} from "./project-trpc.schemas.ts";
import { PROJECT_LEGACY_KEY_REVOKED_EVENT_TYPE } from "./project.events.ts";
import {
  projectAggregateMemberCandidatesSchema,
  projectAggregateRuleUpdatedSchema,
  projectApiKeyRevokedSchema,
  projectArchivedSchema,
  projectFirstMessageSchema,
  projectLegacyKeyNoticeClosedSchema,
  projectLegacyKeyNoticeSchema,
  projectLegacyKeysSchema,
  projectLegacyKeyStatusSchema,
  projectPersonalPrivacySchema,
  projectProvisionedSchema,
  projectSettingsSavedSchema,
} from "./project.responses.ts";

export const projectTrpc = defineTrpcContract("project")
  .mutation("create")
  .withInput(projectCreateInputSchema)
  .withOutput(projectProvisionedSchema)

  // Whether the project has ever received a trace, which is what the setup
  // screens wait on.
  .query("getHasFirstMessage")
  .withInput(projectScopeSchema)
  .withOutput(projectFirstMessageSchema)

  // Whether the legacy project key still works. Never the key itself.
  .query("getLegacyKeyStatus", {
    invalidatedBy: [{ event: PROJECT_LEGACY_KEY_REVOKED_EVENT_TYPE, scope: "projectId" }],
  })
  .withInput(projectScopeSchema)
  .withOutput(projectLegacyKeyStatusSchema)

  // Every project in the organisation the caller can manage that still holds a
  // live legacy key. The API keys screen is organisation-wide, so its nudge is
  // too: one project's revoke never speaks for another's.
  .query("legacyKeys", {
    invalidatedBy: [{ event: PROJECT_LEGACY_KEY_REVOKED_EVENT_TYPE, scope: "organizationId" }],
  })
  .withInput(projectLegacyKeysInputSchema)
  .withOutput(projectLegacyKeysSchema)

  // Whether this reader is the owner told that the project's own old key was refused.
  .query("legacyKeyNotice", {
    invalidatedBy: [{ event: PROJECT_LEGACY_KEY_REVOKED_EVENT_TYPE, scope: "projectId" }],
  })
  .withInput(projectScopeSchema)
  .withOutput(projectLegacyKeyNoticeSchema)

  // The owner closes that notice for good.
  .mutation("closeLegacyKeyNotice")
  .withInput(projectScopeSchema)
  .withOutput(projectLegacyKeyNoticeClosedSchema)

  // Revokes the legacy project key for good and shows no new key.
  .mutation("revokeProjectApiKey")
  .withInput(projectScopeSchema)
  .withOutput(projectApiKeyRevokedSchema)

  .mutation("update")
  .withInput(projectUpdateInputSchema)
  .withOutput(projectSettingsSavedSchema)

  // Archives a DIFFERENT project than the one the caller is currently in.
  .mutation("archiveById")
  .withInput(projectArchiveByIdInputSchema)
  .withOutput(projectArchivedSchema)

  // ADR-177: an organisation admin edits which projects an aggregate reads.
  .mutation("updateAggregateRule")
  .withInput(projectUpdateAggregateRuleInputSchema)
  .withOutput(projectAggregateRuleUpdatedSchema)

  // ADR-177: what an explicit rule may name, owners included; organisation admins only.
  .query("aggregateMemberCandidates")
  .withInput(projectAggregateMemberCandidatesInputSchema)
  .withOutput(projectAggregateMemberCandidatesSchema)

  // ADR-272: what a screen says about personal projects. Every read inside one still asks authz.
  .query("personalPrivacy")
  .withInput(projectPersonalPrivacyInputSchema)
  .withOutput(projectPersonalPrivacySchema)
  .build();
