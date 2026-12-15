/**
 * The write ops function (ADR-202, amendment 2026-12-10): test weekly digests mailed to one active
 * member of the approved organization, at their own address, through the digest module.
 * Spec: modules/staff-access/specs/staff-access-functions-digest.feature
 */
import { z } from "zod";

import { entry, staffAccessPageSchema } from "./staff-access-function-shapes.ts";

// The digest module's own words, spelled here so the router's type graph stays off its contract.
const digestTestTemplateSchema = z.enum(["auto", "every-row", "stats"]);

export const STAFF_ACCESS_DIGEST_FUNCTIONS = {
  "digest.send_test": entry({
    title: "Send one member of the organization test weekly digests (sends email)",
    scope: "org",
    writes: true,
    answers:
      "Whether the weekly digest renders and arrives for a real member: mails that member, at " +
      "their own account's address, a test of their week in this organization, one per template " +
      "('auto' is what they would get, 'every-row' every row with data, 'stats' the simple " +
      "stats email whatever their A/B version), whatever the release " +
      "flag says. Refused for anyone who is not an active member; five calls an hour per " +
      "organization. No send is recorded, so their Monday digest still goes.",
    input: z
      .object({
        /** The member: their user id, or the address their account has (anything with an @). */
        member: z.string().trim().min(1).max(320),
        /** Which tests to send; "auto" alone when left out. */
        templates: z.array(digestTestTemplateSchema).min(1).max(3).optional(),
      })
      .strict(),
    output: z
      .object({
        userId: z.string(),
        tests: staffAccessPageSchema(
          z
            .object({
              template: digestTestTemplateSchema,
              outcome: z.enum(["sent", "skipped", "failed"]),
              /** The digest version the test rendered; null unless sent. */
              templateId: z.string().nullable(),
              /** Why nothing went; null unless skipped. */
              reason: z.string().nullable(),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
};
