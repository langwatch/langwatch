/**
 * One screened sign-up in the signups channel (ADR-223): green allow, amber unsure, red refuse.
 * Unsure and refuse carry Accept and Switch off, which open the Ops pages that act.
 * Spec: specs/auth/sign-up-screening.feature
 */
import { z } from "zod";

import { bold, code, defineNotice, type NoticeAction, type NoticeColour } from "../notice.ts";
import { userInOps } from "./ops-links.ts";

const signUpScreenedSchema = z.object({
  screeningId: z.string().min(1),
  decision: z.enum(["allow", "unsure", "refuse"]),
  /** `watch` refuses nobody, so a refusal reads "would be refused"; `enforce` reads "refused". */
  mode: z.enum(["watch", "enforce"]),
  /** `existing`: an old account, at its first gated door; `company`: a company being made. */
  door: z.enum(["social", "passkey", "email", "existing", "company"]),
  /** The signals' words, already short and free of personal data. */
  reason: z.string().min(1),
  userEmail: z.string().min(1),
  userName: z.string().nullish(),
  /** The account the door wrote; absent where none was written. */
  userId: z.string().min(1).nullish(),
  /** On the `company` door: the company created or renamed, and recent ones built like it. */
  companyName: z.string().nullish(),
  lookAlikes: z.array(z.string()).max(5).optional(),
  appUrl: z.url(),
});

export type SignUpScreenedNoticeProps = z.input<typeof signUpScreenedSchema>;

const COLOUR = { allow: "green", unsure: "amber", refuse: "red" } as const satisfies Record<
  string,
  NoticeColour
>;
const TONE = { allow: "signup", unsure: "warning", refuse: "failure" } as const;
const DOOR = {
  social: "Google, GitHub or SSO",
  passkey: "Passkey",
  email: "Email",
  existing: "Existing account, at its first gated door",
  company: "Company created or renamed",
} as const;

/** In enforce a refusal refuses: no account, or a refused company's account switched off. */
const titleOf = (props: z.output<typeof signUpScreenedSchema>): string => {
  const enforced = props.decision === "refuse" && props.mode === "enforce";
  if (props.decision === "allow") return "New sign-up allowed";
  if (props.door === "existing") return "Existing account under review";
  if (props.door === "company") {
    return enforced ? "Company refused, account switched off" : "Company under review";
  }
  // A refusal with an account was let in anyway (an organization's own connection): held.
  if (props.decision === "unsure" || (enforced && props.userId)) return "New sign-up under review";
  return enforced ? "Sign-up refused" : "New sign-up would be refused";
};

const opsUrl = (appUrl: string, path: string): string => `${appUrl.replace(/\/+$/, "")}${path}`;

/** Accept clears the review on the users page; Switch off opens ADR-209's suspension. */
export const reviewActions = ({
  appUrl,
  userId,
}: {
  appUrl: string;
  userId: string;
}): NoticeAction[] => [
  {
    label: "Accept",
    url: opsUrl(appUrl, `/ops/users?q=${encodeURIComponent(userId)}&review=accept`),
    primary: true,
  },
  {
    label: "Switch off",
    url: opsUrl(appUrl, `/ops/suspensions?suspend=${encodeURIComponent(userId)}`),
  },
];

/** No account, no buttons; an open verdict acts on the account, an allowed one opens it. */
function actionsFor({
  appUrl,
  userId,
  reviewable,
}: {
  appUrl: string;
  userId: string | null | undefined;
  reviewable: boolean;
}): NoticeAction[] {
  if (!userId) return [];
  if (reviewable) return reviewActions({ appUrl, userId });
  return [userInOps({ appUrl, userId })];
}

export const signUpScreenedNotice = defineNotice({
  id: "sign-up-screened",
  title: "A sign-up was screened",
  sentWhen:
    "Every screened sign-up, coloured by its verdict; past 10 refusals in 15 minutes the refusals wait for one digest. To the signups channel.",
  schema: signUpScreenedSchema,
  compose: (props) => {
    const who = props.userName ? [bold(props.userName), ` · ${props.userEmail}`] : props.userEmail;
    const reviewable = props.decision !== "allow";
    const actions = actionsFor({ appUrl: props.appUrl, userId: props.userId, reviewable });
    return {
      tone: TONE[props.decision],
      colour: COLOUR[props.decision],
      title: titleOf(props),
      summary: who,
      fields: [
        { label: "Why", value: props.reason },
        { label: "Door", value: DOOR[props.door] },
        ...(props.companyName ? [{ label: "Company", value: props.companyName }] : []),
        ...(props.lookAlikes?.length
          ? [{ label: "Look-alikes", value: props.lookAlikes.join(" · ") }]
          : []),
        { label: "Screening", value: code(props.screeningId) },
      ],
      ...(reviewable && !props.userId ? { note: "No account was written." } : {}),
      actions,
    };
  },
  fixtures: {
    allowed: {
      screeningId: "signupscreening_1",
      decision: "allow",
      mode: "watch",
      door: "social",
      reason: "No warning signs",
      userEmail: "riley.chen@acme.example",
      userName: "Riley Chen",
      userId: "user_riley",
      appUrl: "https://app.langwatch.ai",
    },
    "under review": {
      screeningId: "signupscreening_2",
      decision: "unsure",
      mode: "watch",
      door: "email",
      reason: "Random-looking address",
      userEmail: "xkqzvbtw@mail.example",
      userId: "user_xkqzvbtw",
      appUrl: "https://app.langwatch.ai",
    },
    "would be refused": {
      screeningId: "signupscreening_3",
      decision: "refuse",
      mode: "watch",
      door: "passkey",
      reason: "Random-looking address · Numbered suffix",
      userEmail: "xkqzvbt4471@mail.example",
      userId: "user_xkqzvbt4471",
      appUrl: "https://app.langwatch.ai",
    },
    "refused with no account": {
      screeningId: "signupscreening_4",
      decision: "refuse",
      mode: "enforce",
      door: "email",
      reason: "Throwaway domain",
      userEmail: "sam@throwaway.example",
      appUrl: "https://app.langwatch.ai",
    },
    "company under review": {
      screeningId: "signupscreening_5",
      decision: "unsure",
      mode: "watch",
      door: "company",
      reason: "Company name in a series",
      userEmail: "sam@mail.example",
      userName: "Sam Rivera",
      userId: "user_sam",
      companyName: "acme1003",
      lookAlikes: ["acme1002", "acme1001"],
      appUrl: "https://app.langwatch.ai",
    },
  },
});
