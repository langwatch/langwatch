/**
 * Essential or Strict for the whole organization, what each stores and what Strict costs.
 * Strict is the LangWatch PII Redaction Model. Spec:
 * modules/data-privacy/specs/pii-redaction-level-picker.feature
 */

import {
  type DataPrivacyConfig,
  type DataPrivacyRule,
  hidesNames,
  type PiiLevel,
} from "@langwatch/data-privacy-contract";
import {
  PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS,
  PII_REDACTION_USD_PER_MILLION_CHARACTERS,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { usagePriceIn } from "@langwatch/enterprise-billing-contract";

import type {
  PrivacyBillingCurrency,
  PrivacyBillingCurrencyReading,
  PrivacyLicence,
} from "./data-privacy-host.ts";
import {
  CREDITS_LANDING,
  CREDITS_UNREADABLE,
  NOT_SHOWN_CREDITS,
  type PrivacyStrictCredits,
  strictPayerSentence,
} from "./strict-credits.ts";

/** The two levels the organization picker offers. */
export type OrganizationPiiLevel = "essential" | "strict";

export const PII_REDACTION_MODEL_NAME = "LangWatch PII Redaction Model";

/** The published price per 1M characters in the reader's currency: "$0.50" or "€0.425". */
export const piiRedactionModelPriceIn = (currency: PrivacyBillingCurrency): string =>
  usagePriceIn({ usd: PII_REDACTION_USD_PER_MILLION_CHARACTERS, currency });

/** What the price is for; only the euro price leaves VAT out. */
export const piiRedactionModelPriceUnit = (currency: PrivacyBillingCurrency): string =>
  `per 1M characters${currency === "EUR" ? " excl. VAT" : ""}, pay as you go`;

export const STRICT_BILLING_NOTE =
  "Pay as you go, no quota or plan. Every span the model answers is billed by the characters sent, even when it finds nothing. Spans that fall back to the rule-based detector are free. Essential stays included.";
const STRICT_FREE_NOTE = "Strict has no charge for your organization.";
const STRICT_LICENSED_NOTE =
  "Strict is included with your Enterprise license, with no usage price.";

/** Why Strict is included: the organization's free list on Cloud, the license self-hosted. */
export function includedFor({ licensed }: { licensed: boolean }): string {
  return licensed ? "with your Enterprise license" : "for your organization";
}

export function strictFreeNote({ licensed }: { licensed: boolean }): string {
  return licensed ? STRICT_LICENSED_NOTE : STRICT_FREE_NOTE;
}

/** While LangWatch's monthly limit has stopped the model; `until` as "1 January". */
export const strictStoppedLabel = (until: string): string => `Stopped until ${until}`;

const STRICT_SPLIT_NOTE = `A span over ${PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS.toLocaleString("en-US")} characters is sent to the model in several parts`;

/**
 * When a span falls back: where it is not split, also over the limit the process routes by. Where
 * it is, no length does, and the note says how a split span is billed unless Strict is included.
 */
export function strictFallbackNote({ split, free = false }: { split: boolean; free?: boolean }) {
  const when = split
    ? "If the model cannot answer a span"
    : `If the model is unavailable or a span's text is over ${PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS.toLocaleString("en-US")} characters in total`;
  const note = `${when}, that span is redacted by our rule-based detector instead.`;
  if (!split) return note;
  return free
    ? `${note} ${STRICT_SPLIT_NOTE}.`
    : `${note} ${STRICT_SPLIT_NOTE} and billed once on its own characters; the overlap between parts is free.`;
}
/** What the rule-based detector leaves in the text; alone at Custom, which no model reads. */
export const RULE_BASED_LIMIT =
  "The rule-based detector looks for names in Latin, Cyrillic, Greek, Arabic, Hindi and Telugu script, and finds few in Chinese. It does not hide names in any other script, such as Hebrew, Japanese, Korean or Thai. A name inside a file name, a path, a handle or an ID can stay.";
/** The same where the page knows Strict runs on it and the model could take over. */
export const RULE_BASED_LIMIT_NOTE = `${RULE_BASED_LIMIT} The ${PII_REDACTION_MODEL_NAME} finds more.`;
const STRICT_RULE_BASED = `Strict here uses the rule-based detector. ${RULE_BASED_LIMIT_NOTE}`;
/** Self-hosted without a license, while no rule of the organization hides names. */
export const NAMES_NEED_LICENSE_NOTE =
  "Hiding names and places needs an Enterprise license, which your organization does not have.";

/** Self-hosted Strict without the model: why, and what to do. Never names LangWatch Cloud. */
export const STRICT_RULE_BASED_NOTES = {
  "turn-on": `${STRICT_RULE_BASED} Your Enterprise license includes the ${PII_REDACTION_MODEL_NAME}: ask whoever runs your deployment to turn it on.`,
  licence: STRICT_RULE_BASED,
  /** Cloud, for an organization the model is not offered to. */
  cloud: `Strict here uses the rule-based detector. ${RULE_BASED_LIMIT}`,
} as const;
export type StrictRuleBasedNote = keyof typeof STRICT_RULE_BASED_NOTES;

export const STRICT_BILLED_NOTE =
  "Strict is billed from the next trace. Projects or teams with their own Strict rule keep it when the organization moves to Essential.";

export const STRICT_RULE_BASED_BADGE = "Currently on rule-based, no charge";
export const SWITCH_TO_MODEL_LABEL = "Switch to the PII Redaction Model";
export const STRICT_ACCEPTANCE_NOTE = `Switching to the model asks an organization admin to accept its price first. ${RULE_BASED_LIMIT_NOTE}`;
/** Shown for Strict and for a Custom rule that ticks names, until the price is accepted. */
export const NAMES_AWAIT_ADMIN_NOTE =
  "A new rule can hide names and places once an organization admin accepts the model's price. A rule that already hides them keeps the rule-based detector, at no charge.";
export const STRICT_AWAITS_ADMIN_NOTE = `${NAMES_AWAIT_ADMIN_NOTE} ${RULE_BASED_LIMIT_NOTE}`;

/**
 * The model on offer: priced in the subscription's currency; priced before that currency is read,
 * so no price is quoted, picking Strict waits and `readPrice` reads the plan again; or included
 * (free list on Cloud, licence self-hosted). `split`: long spans go in parts (ADR-207).
 */
export type PiiRedactionModel =
  | PricedOrIncludedModel
  | {
      kind: "model";
      free: false;
      split: boolean;
      currency: "unknown";
      /** The first read is still in flight: the price area waits quietly, offering no retry. */
      loading: boolean;
      readPrice: () => Promise<void>;
    };

type PricedOrIncludedModel =
  | { kind: "model"; free: false; split: boolean; currency: PrivacyBillingCurrency }
  | {
      kind: "model";
      free: true;
      split: boolean;
      licensed: boolean;
      /** LangWatch's monthly limit stopped the model until this day, "1 January". */
      stoppedUntil?: string;
    };

/** The day a stopped model runs again; undefined while it runs, and always at a price. */
export function stoppedUntilOf(model: PiiRedactionModel): string | undefined {
  return model.free ? model.stoppedUntil : undefined;
}

/** What the page offers for Strict: the model, the rule-based detector with a note, or null. */
export type PiiRedactionModelOffer =
  | PiiRedactionModel
  | { kind: "rule-based"; note: Exclude<StrictRuleBasedNote, "licence"> }
  /**
   * `activate`: this reader may activate a license, so the advert links there. `namesLocked`: no
   * rule of the organization hides names, so without the license none can start.
   */
  | { kind: "rule-based"; note: "licence"; activate: boolean; namesLocked: boolean }
  | null;

type OfferInput = Parameters<typeof piiRedactionModelOfferOf>[0];

/** On Cloud the flag gates the model and the free list prices it; with no flag, the note. */
function cloudOfferOf({
  modelFlag,
  freeFlag,
  stoppedUntil,
  splitFlag,
  currency,
  readPrice,
}: Omit<OfferInput, "isSaaS" | "licence" | "mayManageLicence">): PiiRedactionModelOffer {
  if (modelFlag === undefined) return null;
  if (!modelFlag) return { kind: "rule-based", note: "cloud" };
  if (freeFlag) {
    const free = { kind: "model", free: true, split: splitFlag, licensed: false } as const;
    return stoppedUntil ? { ...free, stoppedUntil } : free;
  }
  const priced = { kind: "model", free: false, split: splitFlag } as const;
  return currency === "unknown" || currency === "loading"
    ? { ...priced, currency: "unknown", loading: currency === "loading", readPrice }
    : { ...priced, currency };
}

/**
 * The Strict offer. Self-hosted, the model comes with the Enterprise license, never priced:
 * licensed with the flag, the model; licensed without it, ask for it; unlicensed, the advert;
 * a plan unread, no offer.
 */
export function piiRedactionModelOfferOf({
  isSaaS,
  modelFlag,
  freeFlag,
  stoppedUntil,
  splitFlag,
  licence,
  mayManageLicence,
  rulesHidingNames,
  currency,
  readPrice,
}: {
  isSaaS: boolean;
  /** `undefined` while the flags are not answered yet: no offer then, so nothing flashes. */
  modelFlag: boolean | undefined;
  freeFlag: boolean;
  /** The day the model runs again for an organization past LangWatch's monthly limit. */
  stoppedUntil?: string | undefined;
  splitFlag: boolean;
  licence: PrivacyLicence;
  mayManageLicence: boolean;
  /** The snapshot's count; `undefined` until it is read, and then nothing is locked. */
  rulesHidingNames?: number | undefined;
  /** The subscription's currency, which a priced Cloud offer quotes in. */
  currency: PrivacyBillingCurrencyReading;
  /** Reads the subscription's plan again, for a price not read yet. */
  readPrice: () => Promise<void>;
}): PiiRedactionModelOffer {
  if (isSaaS) {
    return cloudOfferOf({ modelFlag, freeFlag, stoppedUntil, splitFlag, currency, readPrice });
  }
  if (licence === "loading" || licence === "unknown" || modelFlag === undefined) return null;
  if (licence === "none") {
    const namesLocked = rulesHidingNames === 0;
    return { kind: "rule-based", note: "licence", activate: mayManageLicence, namesLocked };
  }
  return modelFlag
    ? { kind: "model", free: true, split: false, licensed: true }
    : { kind: "rule-based", note: "turn-on" };
}

/**
 * Where the organization stands on the model's price. On Cloud at a price, Strict runs the model
 * only once an organization admin accepted it (ADR-201 decision 15); until then it is
 * rule-based, at no charge. The free list, a license and the rule-based offers need none.
 */
export type ModelAcceptance = "not-needed" | "accepted" | "can-accept" | "awaiting-admin";

export function modelAcceptanceOf({
  offer,
  accepted,
  canAccept,
}: {
  offer: PiiRedactionModelOffer;
  /** The snapshot's word, or an acceptance given on this page. */
  accepted: boolean;
  /** The reader is an organization admin, the only one the acceptance is open to. */
  canAccept: boolean;
}): ModelAcceptance {
  if (offer?.kind !== "model" || offer.free) return "not-needed";
  if (accepted) return "accepted";
  return canAccept ? "can-accept" : "awaiting-admin";
}

/** Strict is rule-based until an admin accepts the price. */
export function awaitsAcceptance(acceptance: ModelAcceptance): boolean {
  return acceptance === "can-accept" || acceptance === "awaiting-admin";
}

/** The second thought a level change asks for, or null when it needs none. */
type LevelChangeConfirmation = {
  title: string;
  description: string;
  confirmLabel: string;
  /** At $0 with nobody to pay: confirming goes to Add credits instead (ADR-250). */
  addsCredits?: boolean;
  /** The balance is unread or not landed yet: confirming reads it again and saves nothing. */
  checksCredits?: boolean;
};

/** Strict waits on a balance billing could not read, or on credits paid but not landed yet. */
function creditsWaitingConfirmation({
  credits,
  afterPayment,
}: {
  credits: PrivacyStrictCredits;
  afterPayment: boolean;
}): LevelChangeConfirmation | null {
  if (credits.kind === "failed") {
    return {
      title: "Turn on Strict?",
      description: CREDITS_UNREADABLE,
      confirmLabel: "Try again",
      checksCredits: true,
    };
  }
  if (credits.kind === "empty" && afterPayment) {
    return {
      title: "Turn on Strict?",
      description: CREDITS_LANDING,
      confirmLabel: "Check again",
      checksCredits: true,
    };
  }
  return null;
}

/** A confirmation that records the acceptance moves every Strict rule of the organization. */
const ACCEPTANCE_COVERS =
  "This covers every Strict rule in your organization: each one moves to the model and is billed. ";

/** The switch records the acceptance and saves no level, so it names the price alone. */
export const switchToModelConfirmation = (
  currency: PrivacyBillingCurrency,
): LevelChangeConfirmation => ({
  title: "Switch to the PII Redaction Model?",
  description: `${piiRedactionModelPriceIn(currency)} ${piiRedactionModelPriceUnit(currency)}. ${ACCEPTANCE_COVERS}Your organization's level does not change.`,
  confirmLabel: "Accept and switch",
});

/** A Custom rule never runs the model, but hiding names from now on needs its price accepted. */
const customNamesConfirmation = (currency: PrivacyBillingCurrency): LevelChangeConfirmation => ({
  title: "Hide names and places?",
  description: `Hiding names and places needs your organization to accept the price of the ${PII_REDACTION_MODEL_NAME}: ${piiRedactionModelPriceIn(currency)} ${piiRedactionModelPriceUnit(currency)}. ${ACCEPTANCE_COVERS}A Custom rule keeps the rule-based detector and is not billed.`,
  confirmLabel: "Accept and save",
});

/** Asked before a rule or the organization stops hiding names; `note`: what the way back needs. */
const stopHidingNamesConfirmation = ({
  note,
  confirmLabel,
}: {
  note: string;
  confirmLabel: string;
}): LevelChangeConfirmation => ({
  title: "Stop hiding names and places?",
  description: note,
  confirmLabel,
});

export function levelChangeConfirmation({
  from,
  to,
  model,
  acceptance,
  credits = NOT_SHOWN_CREDITS,
  afterPayment = false,
}: {
  from: PiiLevel;
  to: OrganizationPiiLevel;
  model: PricedOrIncludedModel;
  acceptance: ModelAcceptance;
  /** Who pays, while prepaid credits are released; not shown keeps the words below. */
  credits?: PrivacyStrictCredits;
  /** Asked again on the way back from a paid checkout. */
  afterPayment?: boolean;
}): LevelChangeConfirmation | null {
  const replacesCustom = from === "custom" ? "This replaces your custom PII settings. " : "";
  if (to === "strict" && !model.free) {
    const waiting = creditsWaitingConfirmation({ credits, afterPayment });
    if (waiting) return waiting;
    const covers = acceptance === "can-accept" ? ACCEPTANCE_COVERS : "";
    const payer = strictPayerSentence(credits);
    const addsCredits = credits.kind === "empty";
    return {
      title: "Turn on Strict?",
      description: `${replacesCustom}Strict uses the ${PII_REDACTION_MODEL_NAME} at ${piiRedactionModelPriceIn(model.currency)} ${piiRedactionModelPriceUnit(model.currency)}. ${covers}${payer ? `${payer} ` : ""}Turn it on?`,
      confirmLabel: addsCredits ? "Add credits" : "Turn on Strict",
      ...(addsCredits ? { addsCredits } : {}),
    };
  }
  // Back from checkout, nothing saves unasked, even where the model costs nothing.
  if (to === "strict" && afterPayment) {
    return {
      title: "Turn on Strict?",
      description: `${replacesCustom}Strict uses the ${PII_REDACTION_MODEL_NAME}, at no charge for your organization. Turn it on?`,
      confirmLabel: "Turn on Strict",
    };
  }
  return replaceCustomConfirmation({ from, to });
}

function replaceCustomConfirmation({
  from,
  to,
}: {
  from: PiiLevel;
  to: OrganizationPiiLevel;
}): LevelChangeConfirmation | null {
  if (from !== "custom") return null;
  return {
    title: "Replace custom PII settings?",
    description: `This replaces your custom PII settings with ${to === "strict" ? "Strict" : "Essential"}.`,
    confirmLabel: "Replace",
  };
}

export const ESSENTIAL_FINDS = "Emails, phones, cards, IPs and national IDs";
export const ESSENTIAL_MISSES = "Does not find names or street addresses";
export const STRICT_GAPS =
  "Some city and country names, and dates of birth. Code fields named like personal data (a variable called email) can be masked when they should not be. Exceptions in each rule still apply.";

/** The level the organization picker shows, or null when it is Off or Custom. */
export function organizationPiiLevel(level: PiiLevel | undefined): OrganizationPiiLevel | null {
  return level === "essential" || level === "strict" ? level : null;
}

/** What a level change or a rule save does next: save, ask first, or wait for the price. */
export type PiiLevelStep =
  | { kind: "save" }
  | { kind: "ask"; confirmation: LevelChangeConfirmation }
  | { kind: "wait" };

export const PII_LEVEL_STEP_WAITING: LevelChangeConfirmation = {
  title: "Turn on Strict?",
  description:
    "Strict's price is in your subscription's currency, which hasn't loaded yet. Try again to read it.",
  confirmLabel: "Try again",
};

/** A change to Strict before the price is read waits; any other asks what it asks, or saves. */
export function levelChangeStep({
  from,
  to,
  model,
  acceptance,
  credits = NOT_SHOWN_CREDITS,
  afterPayment = false,
  leavingNote = null,
}: {
  from: PiiLevel;
  to: OrganizationPiiLevel;
  model: PiiRedactionModel;
  acceptance: ModelAcceptance;
  credits?: PrivacyStrictCredits;
  afterPayment?: boolean;
  /** Set when the stored level hides names and hiding them again would need something first. */
  leavingNote?: string | null;
}): PiiLevelStep {
  if (to === "essential" && leavingNote) {
    const replaces = from === "custom" ? "This replaces your custom PII settings. " : "";
    const confirmation = stopHidingNamesConfirmation({
      note: `${replaces}${leavingNote}`,
      confirmLabel: "Switch to Essential",
    });
    return { kind: "ask", confirmation };
  }
  if (!model.free && model.currency === "unknown") {
    if (to === "strict") return { kind: "wait" };
    const replaces = replaceCustomConfirmation({ from, to });
    return replaces ? { kind: "ask", confirmation: replaces } : { kind: "save" };
  }
  const confirmation = levelChangeConfirmation({
    from,
    to,
    model,
    acceptance,
    credits,
    afterPayment,
  });
  return confirmation ? { kind: "ask", confirmation } : { kind: "save" };
}

/** The switch quotes the price, so it waits for the currency; an included model asks nothing. */
export function switchToModelStep(model: PiiRedactionModel): PiiLevelStep {
  if (model.free) return { kind: "save" };
  if (model.currency === "unknown") return { kind: "wait" };
  return { kind: "ask", confirmation: switchToModelConfirmation(model.currency) };
}

/** A Custom rule that starts hiding names asks for the model's price, once its currency is read. */
function customNamesStep(model: PiiRedactionModel): PiiLevelStep {
  if (model.free) return { kind: "save" };
  if (model.currency === "unknown") return { kind: "wait" };
  return { kind: "ask", confirmation: customNamesConfirmation(model.currency) };
}

/**
 * A rule turned to Strict asks first, quoting the model's price, and waits while its currency is
 * unread; a Custom rule asks only for the acceptance. A reader who cannot accept, or whose
 * organization cannot pay, is not asked: the server refuses the save and the page says why.
 */
export function ruleSaveStep({
  offer,
  acceptance,
  credits = NOT_SHOWN_CREDITS,
  leavingNote = null,
  before,
  wider,
  after,
}: {
  offer: PiiRedactionModelOffer;
  acceptance: ModelAcceptance;
  credits?: PrivacyStrictCredits;
  /** Set when the save stops hiding names and hiding them again would need something first. */
  leavingNote?: string | null;
  before: DataPrivacyConfig | undefined;
  /** The PII settings already in force around the rule, under which the server asks no price. */
  wider?: DataPrivacyConfig["pii"];
  after: DataPrivacyConfig;
}): PiiLevelStep {
  if (leavingNote) {
    const confirmation = stopHidingNamesConfirmation({ note: leavingNote, confirmLabel: "Save" });
    return { kind: "ask", confirmation };
  }
  if (offer?.kind !== "model" || acceptance === "awaiting-admin") return { kind: "save" };
  if (!offer.free && credits.kind === "empty") return { kind: "save" };
  if (after.pii?.level === "custom") {
    const isAlreadyHiding = hidesNames(before?.pii) || hidesNames(wider);
    const asks = acceptance === "can-accept" && hidesNames(after.pii) && !isAlreadyHiding;
    return asks ? customNamesStep(offer) : { kind: "save" };
  }
  const isAlreadyStrict = before?.pii?.level === "strict" || wider?.level === "strict";
  if (after.pii?.level !== "strict" || isAlreadyStrict) return { kind: "save" };
  return levelChangeStep({ from: "essential", to: "strict", model: offer, acceptance });
}

/** What a step's dialog says, in the drawer or the level picker: its question, the wait or none. */
export function piiLevelStepDialog(step: PiiLevelStep | null): LevelChangeConfirmation | null {
  if (step?.kind === "ask") return step.confirmation;
  return step?.kind === "wait" ? PII_LEVEL_STEP_WAITING : null;
}

/** How the picker names a level it does not offer: "Off", or "Custom (2 types)". */
export function otherPiiLevelLabel({
  level,
  entityCount,
}: {
  level: PiiLevel;
  entityCount: number;
}): string {
  if (level === "custom") return `Custom (${entityCount} ${entityCount === 1 ? "type" : "types"})`;
  if (level === "disabled") return "Off";
  return level === "strict" ? "Strict" : "Essential";
}

/** Whether a rule the page shows sets Strict, which also waits on the acceptance. */
export function showsStrictRule({ rules }: { rules: readonly DataPrivacyRule[] }): boolean {
  return rules.some((rule) => rule.config.pii?.level === "strict");
}

/** The organization's own rule, if it has one. */
export function organizationRule({
  rules,
  organizationId,
}: {
  rules: readonly DataPrivacyRule[];
  organizationId: string;
}): DataPrivacyRule | null {
  return (
    rules.find(
      (rule) =>
        rule.scopeType === "ORGANIZATION" && rule.scopeId === organizationId && !rule.personalOnly,
    ) ?? null
  );
}

/** The organization rule at a new PII level; its exceptions and every other field are kept. */
export function withOrganizationPiiLevel({
  config,
  level,
}: {
  config: DataPrivacyConfig;
  level: OrganizationPiiLevel;
}): DataPrivacyConfig {
  const exceptPatterns = config.pii?.exceptPatterns ?? [];
  return {
    ...config,
    pii: { level, ...(exceptPatterns.length > 0 ? { exceptPatterns: [...exceptPatterns] } : {}) },
  };
}

/** One piece of the synthetic example: plain text, a masked value, or a value stored as sent. */
export type ExampleToken =
  | { kind: "text"; text: string }
  | { kind: "masked"; label: string }
  | { kind: "kept"; text: string };

const text = (value: string): ExampleToken => ({ kind: "text", text: value });
const masked = (label: string): ExampleToken => ({ kind: "masked", label });
const kept = (value: string): ExampleToken => ({ kind: "kept", text: value });

export const EXAMPLE_SENT =
  "Hi, this is Daniel Okafor. Please send the replacement to 42 Larkspur Lane, Apt 7, Springfield. You can reach me at daniel.okafor@example.com or +1 541 555 0137.";

/** The same synthetic span as each level stores it. */
export const EXAMPLE_STORED: Record<OrganizationPiiLevel, ExampleToken[]> = {
  essential: [
    text("Hi, this is "),
    kept("Daniel Okafor"),
    text(". Please send the replacement to "),
    kept("42 Larkspur Lane, Apt 7, Springfield"),
    text(". You can reach me at "),
    masked("EMAIL"),
    text(" or "),
    masked("PHONE"),
    text("."),
  ],
  strict: [
    text("Hi, this is "),
    masked("NAME"),
    text(". Please send the replacement to "),
    masked("ADDRESS"),
    text(". You can reach me at "),
    masked("EMAIL"),
    text(" or "),
    masked("PHONE"),
    text("."),
  ],
};
