/**
 * One person's card in #new-signups (ADR-228): the verdict and address, then short chips, then the
 * buttons the verdict calls for. Drawn whole from the card's state on every change; its history is
 * in the thread. Spec: specs/internal-notices/sign-up-cards.feature
 */
import { z } from "zod";

import { defineNotice, moment, type NoticeAction, type NoticeColour } from "../notice.ts";

const verdictSchema = z.enum([
  "allowed",
  "held",
  "held_red",
  "refused",
  "would_be_refused",
  "accepted",
  "switched_off",
]);

const doorSchema = z.enum(["email", "google", "github", "sso", "social", "passkey", "existing"]);

const signUpCardSchema = z.object({
  verdict: verdictSchema,
  email: z.string().min(1),
  /** Every door this person came through, first first. */
  doors: z.array(doorSchema).min(1),
  /** Who decided: a rule's words, or the AI judge's refuse probability (0..1). */
  decidedBy: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("rule"), words: z.string().min(1) }),
    z.object({ kind: z.literal("model"), refuseProbability: z.number().min(0).max(1) }),
    /** The company series decided: its chip already says so, so no second word. */
    z.object({ kind: z.literal("series") }),
    z.object({ kind: z.literal("none") }),
  ]),
  company: z.object({ name: z.string().min(1), seriesCount: z.number().int().min(0) }).nullish(),
  /** Later sign-ups for the same inbox under another address. */
  aliasTries: z.number().int().min(0).default(0),
  userId: z.string().min(1).nullish(),
  appUrl: z.url(),
});

export type SignUpCardNoticeProps = z.input<typeof signUpCardSchema>;
type Verdict = z.infer<typeof verdictSchema>;

const LOOK: Record<Verdict, { emoji: string; lead: string; colour: NoticeColour }> = {
  allowed: { emoji: "✅", lead: "Allowed", colour: "green" },
  held: { emoji: "⚠️", lead: "Held", colour: "amber" },
  held_red: { emoji: "🚨", lead: "Held", colour: "red" },
  refused: { emoji: "⛔", lead: "Refused", colour: "red" },
  would_be_refused: { emoji: "⛔", lead: "Would be refused", colour: "red" },
  accepted: { emoji: "✅", lead: "Accepted", colour: "green" },
  switched_off: { emoji: "⛔", lead: "Switched off", colour: "red" },
};

const DOOR: Record<z.infer<typeof doorSchema>, string> = {
  email: "Email",
  google: "Google",
  github: "GitHub",
  sso: "SSO",
  social: "Social",
  passkey: "Passkey",
  existing: "Old account",
};

const whoDecided = (decided: z.infer<typeof signUpCardSchema>["decidedBy"]): string | null => {
  if (decided.kind === "rule") return decided.words;
  if (decided.kind === "model") return `AI ${Math.round(decided.refuseProbability * 100)}% fake`;
  return null;
};

const companyChip = (company: { name: string; seriesCount: number }): string =>
  company.seriesCount > 0 ? `${company.name} · fake pattern ×${company.seriesCount}` : company.name;

const opsUrl = (appUrl: string, path: string): string => `${appUrl.replace(/\/+$/, "")}${path}`;

/** Accept clears the review on the users page; Switch off opens ADR-209's suspension. */
const reviewActions = ({ appUrl, userId }: { appUrl: string; userId: string }): NoticeAction[] => [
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

const opsUser = ({ appUrl, userId }: { appUrl: string; userId: string }): NoticeAction => ({
  label: "Ops",
  url: opsUrl(appUrl, `/ops/users?q=${encodeURIComponent(userId)}`),
});

function actionsFor({
  verdict,
  userId,
  appUrl,
}: {
  verdict: Verdict;
  userId: string | null | undefined;
  appUrl: string;
}): NoticeAction[] {
  if (!userId) return [];
  if (verdict === "held" || verdict === "held_red") return reviewActions({ appUrl, userId });
  return [opsUser({ appUrl, userId })];
}

export const signUpCardNotice = defineNotice({
  id: "sign-up-card",
  title: "One person's sign-up card",
  sentWhen:
    "The first event for a person posts it to the signups channel; every later event redraws it and adds a line to its thread (ADR-228).",
  schema: signUpCardSchema,
  compose: (props) => {
    const look = LOOK[props.verdict];
    const aliases = props.aliasTries;
    const chips = [
      props.doors.map((door) => DOOR[door]).join(", "),
      whoDecided(props.decidedBy),
      props.company ? companyChip(props.company) : null,
      aliases > 0 ? `${aliases} alias ${aliases === 1 ? "try" : "tries"}` : null,
      props.userId ? null : "No account",
    ].filter((chip): chip is string => chip !== null);
    return {
      kind: "lines",
      emoji: look.emoji,
      lead: look.lead,
      subject: props.email,
      chips,
      actions: actionsFor({ verdict: props.verdict, userId: props.userId, appUrl: props.appUrl }),
      colour: look.colour,
    };
  },
  fixtures: {
    "google, all fine, then a company": {
      verdict: "allowed",
      email: "noor.haddad@acme.example",
      doors: ["google"],
      decidedBy: { kind: "rule", words: "No warning signs" },
      company: { name: "Haddad Labs", seriesCount: 0 },
      userId: "user_noor",
      appUrl: "https://app.langwatch.ai",
    },
    "allowed, then held for a company series": {
      verdict: "held",
      email: "jordan.mvx@acme.example",
      doors: ["email"],
      decidedBy: { kind: "series" },
      company: { name: "acme52116", seriesCount: 37 },
      userId: "user_jordan",
      appUrl: "https://app.langwatch.ai",
    },
    "old account, the AI judge says no": {
      verdict: "held_red",
      email: "kx7wq2mz@acme.example",
      doors: ["existing"],
      decidedBy: { kind: "model", refuseProbability: 0.93 },
      userId: "user_kx7wq2mz",
      appUrl: "https://app.langwatch.ai",
    },
    "banned domain, at two doors": {
      verdict: "refused",
      email: "sam@acme-banned.example",
      doors: ["email", "google"],
      decidedBy: { kind: "rule", words: "Banned domain" },
      appUrl: "https://app.langwatch.ai",
    },
    "trash email": {
      verdict: "refused",
      email: "xo4rstqd@trash-mail.example",
      doors: ["email"],
      decidedBy: { kind: "rule", words: "Trash email" },
      appUrl: "https://app.langwatch.ai",
    },
    "the AI judge says no": {
      verdict: "refused",
      email: "dana.pierce.88@acme.example",
      doors: ["google"],
      decidedBy: { kind: "model", refuseProbability: 0.93 },
      appUrl: "https://app.langwatch.ai",
    },
    "gmail alias tries": {
      verdict: "allowed",
      email: "riley.chen@mailbox.example",
      doors: ["email"],
      decidedBy: { kind: "rule", words: "No warning signs" },
      aliasTries: 2,
      userId: "user_riley",
      appUrl: "https://app.langwatch.ai",
    },
  },
});

/**
 * One line in a card's thread. Slack already shows when it was posted, so the event's own time
 * leads the words only when the line went out late: more than two minutes after the event.
 */
/** A line posted later than this after its event says when the event happened. */
const LATE_LINE_MS = 120_000;

export const signUpCardLineSchema = z.object({
  at: z.number().int(),
  postedAt: z.number().int(),
  words: z.string().min(1),
});

export function renderSignUpCardLine(line: z.input<typeof signUpCardLineSchema>): {
  text: string;
} {
  const parsed = signUpCardLineSchema.parse(line);
  const words = parsed.words.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  if (parsed.postedAt - parsed.at <= LATE_LINE_MS) return { text: words };
  const seconds = Math.floor(parsed.at / 1_000);
  const time = `<!date^${seconds}^{date_short_pretty} at {time}|${moment(parsed.at).plain}>`;
  return { text: `${time} ${words}` };
}
