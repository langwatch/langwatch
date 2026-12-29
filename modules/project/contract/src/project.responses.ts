/**
 * What the project's transports answer, stated once: the tRPC chain declares
 * each procedure's `withOutput` from here, so the shape a client reads is in
 * the contract rather than implied by whatever a handler happened to return.
 */

// Checked against real answers in development and test; production returns
// the handler's own value.

import { dataPrivacyPiiRedactionLevelSchema } from "@langwatch/data-privacy-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  aggregateMemberCandidateSchema,
  aggregateRuleMembersSchema,
} from "./project.aggregate-rule.ts";

/** A project was provisioned; the slug is what the caller navigates to. */
const projectProvisionedSchemaDefinition = z
  .object({ success: z.literal(true), projectSlug: z.string().min(1) })
  .strict();
export interface ProjectProvisionedSchema extends Named<
  typeof projectProvisionedSchemaDefinition
> {}
export const projectProvisionedSchema: ProjectProvisionedSchema =
  projectProvisionedSchemaDefinition;
export type ProjectProvisioned = z.infer<typeof projectProvisionedSchema>;

/** The settings form was saved; the slug may have changed with the name. */
const projectSettingsSavedSchemaDefinition = z
  .object({ success: z.boolean(), projectSlug: z.string().min(1) })
  .strict();
export interface ProjectSettingsSavedSchema extends Named<
  typeof projectSettingsSavedSchemaDefinition
> {}
export const projectSettingsSavedSchema: ProjectSettingsSavedSchema =
  projectSettingsSavedSchemaDefinition;
export type ProjectSettingsSaved = z.infer<typeof projectSettingsSavedSchema>;

/** Whether the project has ever received a trace. */
const projectFirstMessageSchemaDefinition = z.object({ firstMessage: z.boolean() }).strict();
export interface ProjectFirstMessageSchema extends Named<
  typeof projectFirstMessageSchemaDefinition
> {}
export const projectFirstMessageSchema: ProjectFirstMessageSchema =
  projectFirstMessageSchemaDefinition;
export type ProjectFirstMessage = z.infer<typeof projectFirstMessageSchema>;

/** A freshly rotated legacy project write credential. */
const projectApiKeyRotationSchemaDefinition = z.object({ apiKey: z.string().min(1) }).strict();
export interface ProjectApiKeyRotationSchema extends Named<
  typeof projectApiKeyRotationSchemaDefinition
> {}
export const projectApiKeyRotationSchema: ProjectApiKeyRotationSchema =
  projectApiKeyRotationSchemaDefinition;
export type ProjectApiKeyRotation = z.infer<typeof projectApiKeyRotationSchema>;

/** Whether a legacy project key still authenticates and when it last did; never the key itself. */
const projectLegacyKeyStatusSchemaDefinition = z
  .object({ present: z.boolean(), lastUsedAt: z.date().nullable() })
  .strict();
export interface ProjectLegacyKeyStatusSchema extends Named<
  typeof projectLegacyKeyStatusSchemaDefinition
> {}
export const projectLegacyKeyStatusSchema: ProjectLegacyKeyStatusSchema =
  projectLegacyKeyStatusSchemaDefinition;
export type ProjectLegacyKeyStatus = z.infer<typeof projectLegacyKeyStatusSchema>;

/** Whether this reader is told that the project's own old key was refused (project ADR-002). */
const projectLegacyKeyNoticeSchemaDefinition = z.object({ due: z.boolean() }).strict();
export interface ProjectLegacyKeyNoticeSchema extends Named<
  typeof projectLegacyKeyNoticeSchemaDefinition
> {}
export const projectLegacyKeyNoticeSchema: ProjectLegacyKeyNoticeSchema =
  projectLegacyKeyNoticeSchemaDefinition;
export type ProjectLegacyKeyNotice = z.infer<typeof projectLegacyKeyNoticeSchema>;

/** The notice is closed for good; closing it twice, or by anyone else, changes nothing. */
const projectLegacyKeyNoticeClosedSchemaDefinition = z.object({ closed: z.literal(true) }).strict();
export interface ProjectLegacyKeyNoticeClosedSchema extends Named<
  typeof projectLegacyKeyNoticeClosedSchemaDefinition
> {}
export const projectLegacyKeyNoticeClosedSchema: ProjectLegacyKeyNoticeClosedSchema =
  projectLegacyKeyNoticeClosedSchemaDefinition;

/** The legacy project key is gone for good; the answer never carries a key. */
const projectApiKeyRevokedSchemaDefinition = z.object({ revoked: z.literal(true) }).strict();
export interface ProjectApiKeyRevokedSchema extends Named<
  typeof projectApiKeyRevokedSchemaDefinition
> {}
export const projectApiKeyRevokedSchema: ProjectApiKeyRevokedSchema =
  projectApiKeyRevokedSchemaDefinition;
export type ProjectApiKeyRevoked = z.infer<typeof projectApiKeyRevokedSchema>;

/** Archiving is idempotent, and says which of the two happened. */
const projectArchivedSchemaDefinition = z
  .object({ success: z.literal(true), alreadyArchived: z.boolean() })
  .strict();
export interface ProjectArchivedSchema extends Named<typeof projectArchivedSchemaDefinition> {}
export const projectArchivedSchema: ProjectArchivedSchema = projectArchivedSchemaDefinition;
export type ProjectArchived = z.infer<typeof projectArchivedSchema>;

/**
 * One project as `/api/projects` answers it: identity, setup fields, team —
 * no credential (its own gated route) or archive stamp (never listed).
 */
const projectRestSchemaDefinition = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    slug: z.string(),
    language: z.string(),
    framework: z.string(),
    teamId: z.string().min(1),
    createdAt: z.date(),
    updatedAt: z.date(),
  })
  .strict();
export interface ProjectRestSchema extends Named<typeof projectRestSchemaDefinition> {}
export const projectRestSchema: ProjectRestSchema = projectRestSchemaDefinition;
export type ProjectRest = z.infer<typeof projectRestSchema>;

/** One project as its own GET and PATCH answer it: the listing's shape plus its PII level. */
const projectRestDetailSchemaDefinition = projectRestSchema.safeExtend({
  piiRedactionLevel: dataPrivacyPiiRedactionLevelSchema,
});
export interface ProjectRestDetailSchema extends Named<typeof projectRestDetailSchemaDefinition> {}
export const projectRestDetailSchema: ProjectRestDetailSchema = projectRestDetailSchemaDefinition;
export type ProjectRestDetail = z.infer<typeof projectRestDetailSchema>;

/** What an archive answers: the project it archived, and when. */
const projectRestArchivedSchemaDefinition = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    archivedAt: z.date(),
  })
  .strict();
export interface ProjectRestArchivedSchema extends Named<
  typeof projectRestArchivedSchemaDefinition
> {}
export const projectRestArchivedSchema: ProjectRestArchivedSchema =
  projectRestArchivedSchemaDefinition;
export type ProjectRestArchived = z.infer<typeof projectRestArchivedSchema>;

/** An aggregate's rule was replaced; its members are pending until governance reconciles. */
const projectAggregateRuleUpdatedSchemaDefinition = z
  .object({ success: z.literal(true), members: aggregateRuleMembersSchema })
  .strict();
export interface ProjectAggregateRuleUpdatedSchema extends Named<
  typeof projectAggregateRuleUpdatedSchemaDefinition
> {}
export const projectAggregateRuleUpdatedSchema: ProjectAggregateRuleUpdatedSchema =
  projectAggregateRuleUpdatedSchemaDefinition;
export type ProjectAggregateRuleUpdated = z.infer<typeof projectAggregateRuleUpdatedSchema>;

/**
 * One organisation project that still holds a live legacy key, for the screen
 * that offers to revoke it. Never the key, nor any part of it.
 */
const projectLegacyKeySchemaDefinition = z
  .object({
    projectId: z.string(),
    projectName: z.string(),
    projectSlug: z.string(),
    /** Only a personal project's own old key can be refused for its owner (project ADR-002). */
    isPersonal: z.boolean(),
    lastUsedAt: z.date().nullable(),
  })
  .strict();
export interface ProjectLegacyKeySchema extends Named<typeof projectLegacyKeySchemaDefinition> {}
export const projectLegacyKeySchema: ProjectLegacyKeySchema = projectLegacyKeySchemaDefinition;
export type ProjectLegacyKey = z.infer<typeof projectLegacyKeySchema>;

/** Every project the caller can manage that still holds a live legacy key, ordered by name. */
const projectLegacyKeysSchemaDefinition = z.array(projectLegacyKeySchema);
export interface ProjectLegacyKeysSchema extends Named<typeof projectLegacyKeysSchemaDefinition> {}
export const projectLegacyKeysSchema: ProjectLegacyKeysSchema = projectLegacyKeysSchemaDefinition;
export type ProjectLegacyKeys = z.infer<typeof projectLegacyKeysSchema>;

/** Every project an explicit aggregate rule may name, ordered by name. */
const projectAggregateMemberCandidatesSchemaDefinition = z.array(aggregateMemberCandidateSchema);
export interface ProjectAggregateMemberCandidatesSchema extends Named<
  typeof projectAggregateMemberCandidatesSchemaDefinition
> {}
export const projectAggregateMemberCandidatesSchema: ProjectAggregateMemberCandidatesSchema =
  projectAggregateMemberCandidatesSchemaDefinition;

/** What a screen may say about personal projects (ADR-272). Wording only: every read asks authz. */
const projectPersonalPrivacySchemaDefinition = z
  .object({
    /** Overseer access is off: admins do not see inside other people's personal projects. */
    areAdminsClosedOut: z.boolean(),
    /** The project asked about is a personal one closed to the reader, or an aggregate that leaves
     *  out such projects. Told only to a reader whom a role or grant would otherwise let in, or
     *  whose Governance pages name it; false for anyone else, and for an overseer. */
    isClosed: z.boolean(),
  })
  .strict();
export interface ProjectPersonalPrivacySchema extends Named<
  typeof projectPersonalPrivacySchemaDefinition
> {}
export const projectPersonalPrivacySchema: ProjectPersonalPrivacySchema =
  projectPersonalPrivacySchemaDefinition;
export type ProjectPersonalPrivacy = z.infer<typeof projectPersonalPrivacySchema>;
