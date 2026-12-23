import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The most looks an owner is shown, newest first, and how far back they go. */
export const PERSONAL_PROJECT_LOOKS_SHOWN = 50;
export const PERSONAL_PROJECT_LOOKS_DAYS = 90;

const organizationApiPersonalProjectLooksInputSchemaDefinition = z
  .object({ organizationId: z.string().min(1), projectId: z.string().min(1) })
  .strict();
export interface OrganizationApiPersonalProjectLooksInputSchema extends Named<
  typeof organizationApiPersonalProjectLooksInputSchemaDefinition
> {}
export const organizationApiPersonalProjectLooksInputSchema: OrganizationApiPersonalProjectLooksInputSchema =
  organizationApiPersonalProjectLooksInputSchemaDefinition;

/**
 * Who looked inside a personal project, as its owner reads it (ADR-272). A look can cover many
 * projects; nothing here says so, or names another one.
 */
const personalProjectLooksSchemaDefinition = z
  .object({
    looks: z.array(
      z
        .object({
          lookedAt: z.date(),
          /** The person, or whom our staff acted as; null where the record names nobody. */
          name: z.string().nullable(),
          withKey: z.boolean(),
          byStaff: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export interface PersonalProjectLooksSchema extends Named<
  typeof personalProjectLooksSchemaDefinition
> {}
export const personalProjectLooksSchema: PersonalProjectLooksSchema =
  personalProjectLooksSchemaDefinition;
export type PersonalProjectLooks = z.infer<typeof personalProjectLooksSchema>;
