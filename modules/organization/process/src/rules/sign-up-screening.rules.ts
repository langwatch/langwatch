/**
 * The layers of a sign-up screening that need no model: the let-in list, the hard rules and the
 * score from one signal table (ADR-219 decision 2). Spec: specs/auth/sign-up-screening.feature
 */
import type {
  SignUpProviderFacts,
  SignUpScreeningDecider,
  SignUpScreeningDecision,
  SignUpScreeningMode,
  SignUpSignalId,
} from "@langwatch/organization-contract";

/** The score's one table: each signal and its weight; good signs weigh negative, never bypass. */
export const SIGN_UP_SIGNAL_WEIGHTS = {
  random_address: 50,
  numbered_suffix: 20,
  invited: -30,
  established_github: -40,
  company_google_domain: -40,
} as const satisfies Partial<Record<SignUpSignalId, number>>;

type ScoreSignalId = keyof typeof SIGN_UP_SIGNAL_WEIGHTS;

/** At or below `allow` the score allows, at or above `refuse` it refuses; between, the model. */
export const SIGN_UP_SCORE_BANDS = { allow: 20, refuse: 70 } as const;

/**
 * What an invited sign-up the layers would refuse becomes (ADR-219 2.2, v2): `unsure` lets the
 * person in under review; `refuse` is the hardening the owner may switch to.
 */
export const INVITED_SIGN_UP_WOULD_BE_REFUSED_BECOMES: Extract<
  SignUpScreeningDecision,
  "unsure" | "refuse"
> = "unsure";

const ESTABLISHED_GITHUB_ACCOUNT_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const ESTABLISHED_GITHUB_MIN_REPOS_OR_FOLLOWERS = 3;

/** What the sign-up policy knows of the address; read once per screening. */
export type SignUpScreeningFacts = Readonly<{
  letIn: boolean;
  throwaway: boolean;
  banned: boolean;
  invited: boolean;
}>;

export type SignUpRuleVerdict =
  | Readonly<{
      kind: "decided";
      decision: SignUpScreeningDecision;
      decidedBy: Exclude<SignUpScreeningDecider, "model">;
      signalIds: SignUpSignalId[];
    }>
  | Readonly<{ kind: "between_bands"; signalIds: SignUpSignalId[] }>;

/** `SIGN_UP_SCREENING` when set; unset, the cloud watches and a self-hosted one is off. */
export function screeningModeOf({
  setting,
  isSaas,
}: {
  setting: SignUpScreeningMode | undefined;
  isSaas: boolean;
}): SignUpScreeningMode {
  return setting ?? (isSaas ? "watch" : "off");
}

/** Layers 1 to 3, in order; the invitation rule is applied by {@link answerForInvitation}. */
export function screenByRules({
  email,
  facts,
  providerFacts,
  now,
}: {
  email: string;
  facts: SignUpScreeningFacts;
  providerFacts: SignUpProviderFacts | undefined;
  now: number;
}): SignUpRuleVerdict {
  const invited: SignUpSignalId[] = facts.invited ? ["invited"] : [];
  if (facts.letIn)
    return { kind: "decided", decision: "allow", decidedBy: "let_in", signalIds: ["let_in"] };

  const hardRules: SignUpSignalId[] = [];
  if (facts.throwaway) hardRules.push("throwaway_domain");
  if (facts.banned) hardRules.push("banned_domain");
  if (hardRules.length > 0) {
    return {
      kind: "decided",
      decision: "refuse",
      decidedBy: "hard_rule",
      signalIds: [...hardRules, ...invited],
    };
  }

  const signalIds = scoreSignalsOf({ email, invited: facts.invited, providerFacts, now });
  const score = signalIds.reduce((sum, id) => sum + SIGN_UP_SIGNAL_WEIGHTS[id], 0);
  if (score <= SIGN_UP_SCORE_BANDS.allow) {
    return { kind: "decided", decision: "allow", decidedBy: "score", signalIds };
  }
  if (score >= SIGN_UP_SCORE_BANDS.refuse) {
    return { kind: "decided", decision: "refuse", decidedBy: "score", signalIds };
  }
  return { kind: "between_bands", signalIds };
}

/** An invited sign-up that would be refused gets the switch's answer instead. */
export function answerForInvitation({
  decision,
  invited,
}: {
  decision: SignUpScreeningDecision;
  invited: boolean;
}): SignUpScreeningDecision {
  return invited && decision === "refuse" ? INVITED_SIGN_UP_WOULD_BE_REFUSED_BECOMES : decision;
}

function scoreSignalsOf({
  email,
  invited,
  providerFacts,
  now,
}: {
  email: string;
  invited: boolean;
  providerFacts: SignUpProviderFacts | undefined;
  now: number;
}): ScoreSignalId[] {
  const at = email.lastIndexOf("@");
  const local = (at === -1 ? email : email.slice(0, at)).split("+")[0] ?? "";
  const domain = at === -1 ? "" : email.slice(at + 1);
  const present: Record<ScoreSignalId, boolean> = {
    random_address: looksRandom({ local }),
    numbered_suffix: /\d{2,}$/.test(local),
    invited,
    established_github: isEstablishedGithubAccount({ providerFacts, now }),
    company_google_domain:
      providerFacts?.googleHostedDomain !== undefined &&
      providerFacts.googleHostedDomain.toLowerCase() === domain,
  };
  return (Object.keys(SIGN_UP_SIGNAL_WEIGHTS) as ScoreSignalId[]).filter((id) => present[id]);
}

/** Clusters names spell as one sound (`schmidt`, `mkrtchyan`), each read as one consonant. */
const NAME_CONSONANT_CLUSTERS = /sch|tch|ch|sh|th|ph|ck|gh/g;

/**
 * A run of six consonants, or letters and digits alternating four times or more, within one part:
 * a separator (`mark.schmidt`) starts a new part and a digit ends a run, so a name's end never
 * joins the next one.
 */
export function looksRandom({ local }: { local: string }): boolean {
  return local.split(/[^a-z\d]+/).some((part) => looksRandomPart({ part }));
}

function looksRandomPart({ part }: { part: string }): boolean {
  const digits = part.split("").map((character) => /\d/.test(character));
  const alternations = digits.filter((digit, index) => index > 0 && digit !== digits[index - 1]);
  if (alternations.length >= 4) return true;
  const runs = part.replace(NAME_CONSONANT_CLUSTERS, "x").match(/[^aeiouy\d]+/g) ?? [];
  return runs.some((run) => run.length >= 6);
}

function isEstablishedGithubAccount({
  providerFacts,
  now,
}: {
  providerFacts: SignUpProviderFacts | undefined;
  now: number;
}): boolean {
  const createdAt = providerFacts?.githubAccountCreatedAt;
  if (createdAt === undefined || now - createdAt < ESTABLISHED_GITHUB_ACCOUNT_AGE_MS) return false;
  return (
    (providerFacts?.githubPublicRepos ?? 0) >= ESTABLISHED_GITHUB_MIN_REPOS_OR_FOLLOWERS ||
    (providerFacts?.githubFollowers ?? 0) >= ESTABLISHED_GITHUB_MIN_REPOS_OR_FOLLOWERS
  );
}
