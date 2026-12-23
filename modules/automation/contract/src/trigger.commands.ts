import type { Named } from "@langwatch/module";
import { z } from "zod";

import { triggerMatchPlanSchema } from "./trigger-match-plan.ts";
import { triggerQueryMigrationSchema } from "./trigger-query-migration.ts";
import { alertTypeSchema, triggerActionSchema, triggerKindSchema } from "./trigger.ts";

const jsonObjectSchema = z.record(z.string(), z.unknown());

const createTriggerCommandSchemaDefinition = z
  .object({
    id: z.string().min(1).optional(),
    projectId: z.string().min(1),
    name: z.string().min(1),
    action: triggerActionSchema,
    triggerKind: triggerKindSchema.optional(),
    actionParams: jsonObjectSchema,
    filters: jsonObjectSchema.optional(),
    filterQuery: z.string().nullable().optional(),
    query: z.string().nullable().optional(),
    monitorId: z.string().min(1).nullable().optional(),
    matchPlan: triggerMatchPlanSchema.nullable().optional(),
    queryMigration: triggerQueryMigrationSchema.nullable().optional(),
    message: z.string().nullable().optional(),
    alertType: alertTypeSchema.nullable().optional(),
    customGraphId: z.string().min(1).nullable().optional(),
    notificationCadence: z.string().optional(),
    traceDebounceMs: z.number().int().nonnegative().optional(),
    lastRunAt: z.date().nullable().optional(),
    slackTemplateType: z.string().nullable().optional(),
    slackTemplate: z.string().nullable().optional(),
    emailSubjectTemplate: z.string().nullable().optional(),
    emailBodyTemplate: z.string().nullable().optional(),
    /** Written paused when false; active when left out. */
    active: z.boolean().optional(),
    /** Who creates it, and who a Slack secret typed on this create is stored as a connection for. */
    actorId: z.string().min(1).optional(),
    /** Who last saved it; the service writes it from `actorId`. */
    savedById: z.string().min(1).nullable().optional(),
  })
  .strict();
export interface CreateTriggerCommandSchema extends Named<
  typeof createTriggerCommandSchemaDefinition
> {}
export const createTriggerCommandSchema: CreateTriggerCommandSchema =
  createTriggerCommandSchemaDefinition;
export type CreateTriggerCommand = z.infer<typeof createTriggerCommandSchema>;

const updateTriggerCommandSchemaDefinition = z
  .object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    name: z.string().min(1).optional(),
    // An edit may change WHAT an automation is, not just how it's
    // configured: the drawer converts trace<->report<->graph alert, and
    // all three keys travel on every save, so a strict schema without
    // them would 500 as `unrecognized_keys`. `customGraphId` accepts
    // null since a conversion releases the graph.
    action: triggerActionSchema.optional(),
    triggerKind: triggerKindSchema.optional(),
    customGraphId: z.string().min(1).nullable().optional(),
    active: z.boolean().optional(),
    deleted: z.boolean().optional(),
    message: z.string().nullable().optional(),
    actionParams: jsonObjectSchema.optional(),
    filters: jsonObjectSchema.optional(),
    filterQuery: z.string().nullable().optional(),
    query: z.string().nullable().optional(),
    monitorId: z.string().min(1).nullable().optional(),
    matchPlan: triggerMatchPlanSchema.nullable().optional(),
    queryMigration: triggerQueryMigrationSchema.nullable().optional(),
    alertType: alertTypeSchema.nullable().optional(),
    notificationCadence: z.string().optional(),
    traceDebounceMs: z.number().int().nonnegative().optional(),
    lastRunAt: z.date().nullable().optional(),
    pausedReason: z.string().nullable().optional(),
    pausedAt: z.date().nullable().optional(),
    slackTemplateType: z.string().nullable().optional(),
    slackTemplate: z.string().nullable().optional(),
    emailSubjectTemplate: z.string().nullable().optional(),
    emailBodyTemplate: z.string().nullable().optional(),
    /** Who saves it. Left out by a pause, a resume or the platform: the last saver then stands. */
    savedById: z.string().min(1).optional(),
  })
  .strict();
export interface UpdateTriggerCommandSchema extends Named<
  typeof updateTriggerCommandSchemaDefinition
> {}
export const updateTriggerCommandSchema: UpdateTriggerCommandSchema =
  updateTriggerCommandSchemaDefinition;
export type UpdateTriggerCommand = z.infer<typeof updateTriggerCommandSchema>;
