/**
 * One summary for a flood of refused sign-ups (ADR-223 constants: past 10 in 15 minutes), so the
 * channel is not buried. Counts and signal words only. Spec: specs/auth/sign-up-screening.feature
 */
import { z } from "zod";

import { count, defineNotice } from "../notice.ts";

const signUpRefusalDigestSchema = z.object({
  refused: z.number().int().positive(),
  windowMinutes: z.number().int().positive(),
  mode: z.enum(["watch", "enforce"]),
  /** Each signal's words and how many of the refusals named it, most first. */
  reasons: z.array(z.object({ reason: z.string().min(1), count: z.number().int().positive() })),
  appUrl: z.url(),
});

export type SignUpRefusalDigestNoticeProps = z.input<typeof signUpRefusalDigestSchema>;

export const signUpRefusalDigestNotice = defineNotice({
  id: "sign-up-refusal-digest",
  title: "Many sign-ups refused at once",
  sentWhen:
    "More than 10 sign-ups were refused within 15 minutes; one summary of the ones held back, instead of a post each. To the signups channel.",
  schema: signUpRefusalDigestSchema,
  compose: (props) => {
    const verb = props.mode === "watch" ? "would be refused" : "refused";
    return {
      tone: "failure",
      colour: "red",
      title: `${count(props.refused)} more sign-ups ${verb}`,
      summary: `Held back from their own posts: more than 10 refusals within ${props.windowMinutes} minutes.`,
      fields: props.reasons.map((reason) => ({
        label: reason.reason,
        value: count(reason.count),
      })),
      actions: [
        {
          label: "Users in ops",
          url: `${props.appUrl.replace(/\/+$/, "")}/ops/users`,
          primary: true,
        },
      ],
    };
  },
  fixtures: {
    "a flood": {
      refused: 37,
      windowMinutes: 15,
      mode: "watch",
      reasons: [
        { reason: "Random-looking address", count: 31 },
        { reason: "Numbered suffix", count: 29 },
        { reason: "Throwaway domain", count: 6 },
      ],
      appUrl: "https://app.langwatch.ai",
    },
  },
});
