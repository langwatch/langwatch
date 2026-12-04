import { z } from "zod";

import { count, defineNotice } from "../notice.ts";

/** What a card body holds before Slack cuts it; addresses past it become "+N more". */
const BODY_ROOM = 200;

const blockedSignUpSchema = z.object({
  blocked: z
    .array(
      z.object({
        email: z.string().min(1),
        reason: z.string().min(1),
        country: z.string().nullish(),
      }),
    )
    .min(1),
  /** Every refusal this notice stands for; `blocked` may keep only the first few. */
  total: z.number().int().min(1),
});

export type BlockedSignUpNoticeProps = z.input<typeof blockedSignUpSchema>;

/** Cloudflare's country header says `XX` where it does not know, and `T1` for Tor. */
const countryOf = (country: string | null | undefined): string | null => {
  if (!country || country === "XX") return null;
  return country === "T1" ? "Tor" : country;
};

/** The addresses joined, then how many were left out; nothing appended when none were. */
const withRest = ({ shown, rest }: { shown: readonly string[]; rest: number }): string => {
  const more = rest > 0 ? `+${count(rest)} more` : "";
  return [shown.join(", "), more].filter(Boolean).join(" ");
};

const listed = ({ emails, total }: { emails: readonly string[]; total: number }): string => {
  const shown: string[] = [];
  for (const email of emails) {
    const candidate = withRest({ shown: [...shown, email], rest: total - shown.length - 1 });
    if (candidate.length > BODY_ROOM) break;
    shown.push(email);
  }
  return withRest({ shown, rest: total - shown.length });
};

export const blockedSignUpNotice = defineNotice({
  id: "blocked-sign-up",
  title: "Sign up blocked",
  sentWhen:
    "A sign-up is refused as abuse (throwaway address, rate limit, failed human check); the first of a minute alone, the rest in one summary; to the signups channel.",
  schema: blockedSignUpSchema,
  compose: (props) => {
    const [first] = props.blocked;
    if (props.total === 1 && first) {
      return {
        kind: "card",
        tone: "warning",
        title: `Blocked sign up: ${first.email}`,
        subtitle: [first.reason, countryOf(first.country)].filter(Boolean).join(" · "),
      };
    }
    const reasons = [...new Set(props.blocked.map((one) => one.reason))];
    const countries = [...new Set(props.blocked.flatMap((one) => countryOf(one.country) ?? []))];
    return {
      kind: "card",
      tone: "warning",
      title: `${count(props.total)} more sign ups blocked in the same minute`,
      subtitle: [...reasons, ...countries].join(" · "),
      body: listed({ emails: props.blocked.map((one) => one.email), total: props.total }),
    };
  },
  fixtures: {
    "a throwaway address": {
      blocked: [{ email: "riley@temp-mail.cc", reason: "Throwaway email domain", country: "NL" }],
      total: 1,
    },
    "a rate limit from an unknown country": {
      blocked: [{ email: "riley.chen@acme.example", reason: "Too many sign-ups from one network" }],
      total: 1,
    },
    "a minute's flood": {
      blocked: [
        { email: "riley@temp-mail.cc", reason: "Throwaway email domain", country: "NL" },
        { email: "morgan@temp-mail.io", reason: "Throwaway email domain", country: "NL" },
        { email: "sam.okafor@acme.example", reason: "Failed the human check", country: "T1" },
        { email: "noa.bar@acme.example", reason: "Failed the human check", country: "XX" },
        { email: "alex.long-name-for-testing@acme.example", reason: "Failed the human check" },
        { email: "jamie.another-long-address@acme.example", reason: "Failed the human check" },
        { email: "casey.yet-another-long-address@acme.example", reason: "Failed the human check" },
      ],
      total: 41,
    },
  },
});
