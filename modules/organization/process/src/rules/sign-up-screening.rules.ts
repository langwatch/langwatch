/**
 * The layers of a sign-up screening that need no model: the let-in list, the hard rules, the
 * score from one signal table (ADR-223 decision 2) and the company-name series (decision 8).
 * Spec: specs/auth/sign-up-screening.feature
 */
import {
  SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT,
  type SignUpDoor,
  type SignUpModelNoAnswerReason,
  type SignUpProviderFacts,
  type SignUpScreening,
  type SignUpScreeningDecider,
  type SignUpScreeningDecision,
  type SignUpScreeningMode,
  type SignUpSignalId,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

/** The score's one table: each signal and its weight; good signs weigh negative, never bypass. */
export const SIGN_UP_SIGNAL_WEIGHTS = {
  random_address: 50,
  numbered_suffix: 20,
  invited: -30,
  established_github: -40,
  company_google_domain: -40,
} as const satisfies Partial<Record<SignUpSignalId, number>>;

type ScoreSignalId = keyof typeof SIGN_UP_SIGNAL_WEIGHTS;

/** At or below `allow` the score allows, at or above `refuse` it refuses; between, unsure. */
export const SIGN_UP_SCORE_BANDS = { allow: 20, refuse: 70 } as const;

/**
 * What an invited sign-up the layers would refuse becomes (ADR-223 2.2, v2): `unsure` lets the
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

/** The let-in list and the hard rules decide; past them the score answers for the model. */
export type SignUpRuleVerdict =
  | Readonly<{
      kind: "decided";
      decision: SignUpScreeningDecision;
      decidedBy: Extract<SignUpScreeningDecider, "let_in" | "hard_rule">;
      signalIds: SignUpSignalId[];
    }>
  | Readonly<{ kind: "scored"; decision: SignUpScreeningDecision; signalIds: SignUpSignalId[] }>;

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

/** The project holding the model's question, or that this deployment names none. */
export type ScreeningPromptProject =
  | Readonly<{ kind: "project"; projectId: string }>
  | Readonly<{ kind: "none" }>;

/** As set, else LangWatch Cloud's own project; a self-hosted installation has none unless set. */
export function screeningPromptProjectOf({
  setting,
  isSaas,
}: {
  setting: string | undefined;
  isSaas: boolean;
}): ScreeningPromptProject {
  const projectId = setting ?? (isSaas ? SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT : undefined);
  return projectId === undefined ? { kind: "none" } : { kind: "project", projectId };
}

/** The decision model's mode, off whatever its switch says with no prompt or no gateway key. */
export function screeningModelModeOf({
  setting,
  isSaas,
  promptProject,
  hasSignUpKey,
}: {
  setting: SignUpScreeningMode | undefined;
  isSaas: boolean;
  promptProject: ScreeningPromptProject;
  /** Whether the sign-up screening gateway key is set (ADR-223): no key, no model. */
  hasSignUpKey: boolean;
}): SignUpScreeningMode {
  if (promptProject.kind === "none" || !hasSignUpKey) return "off";
  return screeningModeOf({ setting, isSaas });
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
  return { kind: "scored", decision: scoreDecisionOf({ signalIds }), signalIds };
}

/** The band the signals' weights add up to; a signal the table does not weigh adds nothing. */
function scoreDecisionOf({
  signalIds,
}: {
  signalIds: readonly SignUpSignalId[];
}): SignUpScreeningDecision {
  const weights: Partial<Record<SignUpSignalId, number>> = SIGN_UP_SIGNAL_WEIGHTS;
  const score = signalIds.reduce((sum, id) => sum + (weights[id] ?? 0), 0);
  if (score <= SIGN_UP_SCORE_BANDS.allow) return "allow";
  return score >= SIGN_UP_SCORE_BANDS.refuse ? "refuse" : "unsure";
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

/** Signs that keep the score's allow when the model could not answer (ADR-223 v26). */
const VOUCHING_SIGNALS: ReadonlySet<SignUpSignalId> = new Set([
  "invited",
  "established_github",
  "company_google_domain",
]);

/** The doors that write a new account; the others screen one that already works. */
const NEW_ACCOUNT_DOORS: ReadonlySet<SignUpDoor> = new Set(["social", "passkey", "email"]);

/**
 * The score's verdict once the model was asked and gave no answer. Where `holds` is on, a new
 * account it would allow with no good sign is `unsure`: let in, held for review (ADR-223 v26).
 */
export function decisionWithoutAnswer({
  scored,
  reason,
  door,
  signalIds,
  holds,
}: {
  scored: SignUpScreeningDecision;
  reason: SignUpModelNoAnswerReason;
  door: SignUpDoor;
  signalIds: readonly SignUpSignalId[];
  /** LangWatch Cloud with both screening switches on enforce. */
  holds: boolean;
}): SignUpScreeningDecision {
  // No key means the model is off on purpose, not that it failed.
  if (!holds || scored !== "allow" || reason === "model_unavailable") return scored;
  if (!NEW_ACCOUNT_DOORS.has(door)) return scored;
  return signalIds.some((id) => VOUCHING_SIGNALS.has(id)) ? scored : "unsure";
}

/**
 * Whether a verdict is the hold for a missing answer (ADR-223 v26): `unsure` on the score, from
 * signals the score alone allows. An unsure the signals add up to is the score's own.
 */
export function isHeldForMissingAnswer({
  decision,
  decidedBy,
  signalIds,
}: {
  decision: SignUpScreeningDecision | undefined;
  decidedBy: SignUpScreeningDecider | undefined;
  signalIds: readonly SignUpSignalId[];
}): boolean {
  return (
    decision === "unsure" && decidedBy === "score" && scoreDecisionOf({ signalIds }) === "allow"
  );
}

/**
 * Whether a verdict refuses, not only records a refusal: in enforce only, so turning the switch
 * back to watch lets the same sign-up in (ADR-223 decision 4).
 */
export function refusalIsEnforced({
  mode,
  decision,
}: {
  mode: SignUpScreeningMode;
  decision: SignUpScreeningDecision;
}): boolean {
  return mode === "enforce" && decision === "refuse";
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

/**
 * The company name a settings update asks the company-name check about: none when no name was
 * submitted or it is the stored one; the submitted one when the stored name could not be read.
 */
export function renamedCompanyOf({
  submitted,
  stored,
}: {
  submitted: string | undefined;
  stored: string | null;
}): CompanyRename {
  return submitted && submitted !== stored
    ? { kind: "renamed", companyName: submitted }
    : { kind: "unchanged" };
}

/** Whether a settings update renames the company, and to what. */
export type CompanyRename =
  | Readonly<{ kind: "renamed"; companyName: string }>
  | Readonly<{ kind: "unchanged" }>;

/** Cyrillic and Greek letters drawn like Latin ones, read as their Latin twins. */
const LOOK_ALIKE_LETTERS: Readonly<Record<string, string>> = {
  а: "a",
  в: "b",
  е: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
  і: "i",
  ј: "j",
  ѕ: "s",
  ԁ: "d",
  ӏ: "l",
  α: "a",
  β: "b",
  ε: "e",
  ι: "i",
  κ: "k",
  ν: "v",
  ο: "o",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
};

/** The fewest letters a company name keeps beside its number to be counted in a series. */
export const COMPANY_SERIES_MIN_LETTERS = 2;

/** A company name's series key and its whole folded name, or why it can be in no series. */
export type CompanySeriesKey =
  | Readonly<{ kind: "key"; key: string; folded: string }>
  | Readonly<{ kind: "none"; reason: "no_number" | "too_few_letters" | "placeholder" }>;

/** Words many unrelated founders type with a number on a cloud sign-up form: never a series. */
const COMPANY_SERIES_PLACEHOLDER_WORDS: ReadonlySet<string> = new Set([
  "test",
  "demo",
  "org",
  "team",
  "project",
]);

/** A company name with case, full-width and look-alike letters folded and separators dropped. */
export function foldedCompanyNameOf({ companyName }: { companyName: string }): string {
  return companyName
    .normalize("NFKC")
    .toLowerCase()
    .replace(/./gu, (character) => LOOK_ALIKE_LETTERS[character] ?? character)
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * A company name as a series reads it: folded (`foldedCompanyNameOf`), each run of digits read as
 * "#". "ACME-1001" and "ａｃｍｅ１００２" both read "acme#"; "Acme 7 Systems" reads "acme#systems".
 */
export function companySeriesKeyOf({ companyName }: { companyName: string }): CompanySeriesKey {
  const folded = foldedCompanyNameOf({ companyName });
  if (!/\p{Nd}/u.test(folded)) return { kind: "none", reason: "no_number" };
  const letters = folded.match(/\p{L}/gu)?.length ?? 0;
  if (letters < COMPANY_SERIES_MIN_LETTERS) return { kind: "none", reason: "too_few_letters" };
  if (COMPANY_SERIES_PLACEHOLDER_WORDS.has(folded.replace(/\p{Nd}+/gu, ""))) {
    return { kind: "none", reason: "placeholder" };
  }
  return { kind: "key", key: folded.replace(/\p{Nd}+/gu, "#"), folded };
}

/**
 * The account's review: in enforce, unsure waits on review, and so does a refusal that still got
 * in. Watch writes no hold, so a verdict it recorded never holds once enforce is on: the attempt
 * and the fact keep "would be held". A paying organization's member (`exempt`) is never held.
 */
export function reviewRowOf({
  userId,
  screening,
  exempt = false,
  mode,
  createdAt,
}: {
  userId: string;
  screening: Pick<SignUpScreening, "screeningId" | "decision" | "underReview">;
  exempt?: boolean;
  mode: SignUpScreeningMode;
  createdAt: Instant;
}): {
  userId: string;
  screeningId: SignUpScreening["screeningId"];
  decision: SignUpScreening["decision"];
  underReview: boolean;
  settledAt: null;
  createdAt: Instant;
} {
  return {
    userId,
    screeningId: screening.screeningId,
    decision: screening.decision,
    underReview:
      mode === "enforce" && !exempt && (screening.underReview || screening.decision === "refuse"),
    settledAt: null,
    createdAt,
  };
}
