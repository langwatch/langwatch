/**
 * One summary for a flood of refused sign-ups (ADR-223 constants: past 10 in 15 minutes), so the
 * channel is not buried, in the sign-up card look (ADR-228). Counts and words only.
 * Spec: specs/internal-notices/sign-up-cards.feature
 */
import { z } from "zod";

import { count, defineNotice } from "../notice.ts";

const signUpRefusalDigestSchema = z
  .object({
    /** Refused by an enforced rule; watch mode's screening only would have refused the others. */
    refused: z.number().int().nonnegative(),
    wouldBeRefused: z.number().int().nonnegative().default(0),
    windowMinutes: z.number().int().positive(),
    /** Each signal's words and how many of the refusals named it, most first. */
    reasons: z.array(z.object({ reason: z.string().min(1), count: z.number().int().positive() })),
    appUrl: z.url(),
  })
  .refine((props) => props.refused + props.wouldBeRefused > 0, "a digest counts someone");

export type SignUpRefusalDigestNoticeProps = z.input<typeof signUpRefusalDigestSchema>;

export const signUpRefusalDigestNotice = defineNotice({
  id: "sign-up-refusal-digest",
  title: "Many sign-ups refused at once",
  sentWhen:
    "More than 10 sign-ups were refused within 15 minutes; one summary of the ones held back, instead of a post each. To the signups channel.",
  schema: signUpRefusalDigestSchema,
  compose: (props) => {
    const parts = [
      ...(props.refused > 0 ? [`${count(props.refused)} more refused`] : []),
      ...(props.wouldBeRefused > 0
        ? [`${count(props.wouldBeRefused)} ${props.refused > 0 ? "" : "more "}would be refused`]
        : []),
    ];
    return {
      kind: "lines",
      emoji: "⛔",
      lead: parts.join(", "),
      subject: `more than 10 within ${props.windowMinutes} minutes`,
      chips: props.reasons.map((reason) => `${reason.reason} ×${count(reason.count)}`),
      actions: [
        {
          label: "Users in ops",
          url: `${props.appUrl.replace(/\/+$/, "")}/ops/users`,
          primary: true,
        },
      ],
      colour: "red",
    };
  },
  fixtures: {
    "a flood": {
      refused: 0,
      wouldBeRefused: 37,
      windowMinutes: 15,
      reasons: [
        { reason: "Random-looking address", count: 31 },
        { reason: "Numbered suffix", count: 29 },
        { reason: "Trash email", count: 6 },
      ],
      appUrl: "https://app.langwatch.ai",
    },
  },
});
