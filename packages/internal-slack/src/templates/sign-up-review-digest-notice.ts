/**
 * One summary for a flood of unsure sign-ups the decision model gave no answer for (ADR-223
 * constants: past 10 in 15 minutes), so a model outage does not bury the channel. Counts and
 * signal words only. Spec: specs/auth/sign-up-screening.feature
 */
import { z } from "zod";

import { count, defineNotice } from "../notice.ts";

const signUpReviewDigestSchema = z.object({
  underReview: z.number().int().positive(),
  windowMinutes: z.number().int().positive(),
  /** Each signal's words and how many of the held sign-ups named it, most first. */
  reasons: z.array(z.object({ reason: z.string().min(1), count: z.number().int().positive() })),
  appUrl: z.url(),
});

export type SignUpReviewDigestNoticeProps = z.input<typeof signUpReviewDigestSchema>;

export const signUpReviewDigestNotice = defineNotice({
  id: "sign-up-review-digest",
  title: "Many sign-ups under review at once",
  sentWhen:
    "More than 10 sign-ups were unsure within 15 minutes and the decision model gave these no answer; one summary of the ones held back, instead of a post each. To the signups channel.",
  schema: signUpReviewDigestSchema,
  compose: (props) => ({
    tone: "warning",
    colour: "amber",
    title: `${count(props.underReview)} more sign-ups under review`,
    summary: `Held back from their own posts: the decision model gave no answer, past 10 unsure sign-ups within ${props.windowMinutes} minutes.`,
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
  }),
  fixtures: {
    "a model outage": {
      underReview: 42,
      windowMinutes: 15,
      reasons: [
        { reason: "No warning signs", count: 30 },
        { reason: "Random-looking address", count: 12 },
      ],
      appUrl: "https://app.langwatch.ai",
    },
  },
});
