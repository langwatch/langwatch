/**
 * A member who reaches no team yet: where they wait, whom they ask, and their one request.
 * Spec: modules/organization/specs/team-access-waiting.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The page a member with no team lands on, outside the application chrome. */
export const WAITING_FOR_TEAM_ACCESS_PATH = "/waiting-for-access";

/** Whom the waiting member asks: the organization's support contact, then its administrators. */
const teamAccessContactsSchemaDefinition = z.object({
  /** Free text set on the organization: an address, a link or a short instruction. */
  supportContact: z.string().nullable(),
  administrators: z.array(z.object({ name: z.string(), email: z.string().nullable() })),
});
export interface TeamAccessContactsSchema extends Named<
  typeof teamAccessContactsSchemaDefinition
> {}
export const teamAccessContactsSchema: TeamAccessContactsSchema =
  teamAccessContactsSchemaDefinition;
export type TeamAccessContacts = z.infer<typeof teamAccessContactsSchema>;

/**
 * `sent`: mailed now. `already_sent`: told today already. `already_sent_without_project`: told
 * today, but that ask did not name this project. `pending`: an earlier ask is still sending.
 * `not_delivered`: no mail could go, so the member asks someone directly.
 */
const teamAccessRequestOutcomeSchemaDefinition = z.object({
  outcome: z.enum([
    "sent",
    "already_sent",
    "already_sent_without_project",
    "pending",
    "not_delivered",
  ]),
});
export interface TeamAccessRequestOutcomeSchema extends Named<
  typeof teamAccessRequestOutcomeSchemaDefinition
> {}
export const teamAccessRequestOutcomeSchema: TeamAccessRequestOutcomeSchema =
  teamAccessRequestOutcomeSchemaDefinition;
export type TeamAccessRequestOutcome = z.infer<typeof teamAccessRequestOutcomeSchema>;
