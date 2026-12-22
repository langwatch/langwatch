/**
 * PII detection as the online evaluation editor holds it: the kinds of personal data to find and
 * the confidence a finding needs, read from and written to the "presidio/pii_detection" settings,
 * and the redaction note the project's Data privacy level decides.
 * @see modules/monitor/specs/online-evaluation-editor-pii.feature
 */
import {
  AVAILABLE_EVALUATORS,
  type EvaluatorEngine,
  PII_DETECTION_EVALUATOR,
  piiEntitySwitchesOf,
} from "@langwatch/evaluator-contract";
import { NATIONAL_ID_PII_LABELS } from "@langwatch/redaction";

/** Every kind of personal data the PII model finds, as its settings key and the label shown. */
export const PII_ENTITY_CHOICES = [
  { key: "person", label: "Person names" },
  { key: "location", label: "Locations and addresses" },
  { key: "email_address", label: "Email addresses" },
  { key: "phone_number", label: "Phone numbers" },
  { key: "credit_card", label: "Card numbers" },
  { key: "iban_code", label: "IBAN" },
  { key: "ip_address", label: "IP addresses" },
  { key: "crypto", label: "Crypto wallets" },
  { key: "medical_license", label: "Medical licences" },
  { key: "us_ssn", label: "US SSN" },
  { key: "us_passport", label: "US passport" },
  { key: "us_driver_license", label: "US driver's licence" },
  { key: "us_itin", label: "US ITIN" },
  { key: "us_bank_number", label: "US bank number" },
  { key: "uk_nhs", label: "UK NHS number" },
  { key: "sg_nric_fin", label: "Singapore NRIC" },
  { key: "au_abn", label: "Australian ABN" },
  { key: "au_acn", label: "Australian ACN" },
  { key: "au_tfn", label: "Australian TFN" },
  { key: "au_medicare", label: "Australian Medicare" },
  { key: "in_pan", label: "Indian PAN" },
  { key: "in_aadhaar", label: "Indian Aadhaar" },
  { key: "in_vehicle_registration", label: "Indian vehicle registration" },
  { key: "in_voter", label: "Indian voter ID" },
  { key: "in_passport", label: "Indian passport" },
  { key: "br_cpf", label: "Brazilian CPF" },
  ...Object.entries(NATIONAL_ID_PII_LABELS).map(([entity, label]) => ({
    key: entity.toLowerCase(),
    label,
  })),
];

export type PiiJudge = Readonly<{
  /** The settings keys switched on, in the order the choices list them. */
  entities: readonly string[];
  minThreshold: number;
}>;

const DEFAULT_MIN_THRESHOLD = 0.5;

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const CATALOGUE_ENTITIES = recordOf(
  recordOf(AVAILABLE_EVALUATORS[PII_DETECTION_EVALUATOR]?.settings).entities,
).default;

/** The kinds the catalogue switches on by default. */
function catalogueDefaultOf(key: string): boolean {
  return recordOf(CATALOGUE_ENTITIES)[key] === true;
}

function inChoiceOrder(keys: Iterable<string>): string[] {
  const on = new Set(keys);
  return PII_ENTITY_CHOICES.map(({ key }) => key).filter((key) => on.has(key));
}

/** A new PII judge: the catalogue's kinds plus names and locations, which the PII model finds. */
export const DEFAULT_PII_JUDGE: PiiJudge = {
  entities: inChoiceOrder([
    ...PII_ENTITY_CHOICES.map(({ key }) => key).filter(catalogueDefaultOf),
    "person",
    "location",
  ]),
  minThreshold: DEFAULT_MIN_THRESHOLD,
};

/** A saved evaluator's PII settings, its entity switches read by {@link piiEntitySwitchesOf}. */
export function piiJudgeOfSettings(settings: unknown): PiiJudge {
  const fields = recordOf(settings);
  const switches = piiEntitySwitchesOf(fields.entities);
  const entities = inChoiceOrder(
    PII_ENTITY_CHOICES.map(({ key }) => key).filter((key) => switches[key] === true),
  );
  const threshold = fields.min_threshold;
  return {
    entities,
    minThreshold: typeof threshold === "number" ? threshold : DEFAULT_MIN_THRESHOLD,
  };
}

/** One kind ticked or unticked. */
export function withPiiEntityToggled(pii: PiiJudge, key: string): PiiJudge {
  const entities = pii.entities.includes(key)
    ? pii.entities.filter((name) => name !== key)
    : inChoiceOrder([...pii.entities, key]);
  return { ...pii, entities };
}

/** The settings and engine a PII judge saves, keeping every other key the saved settings hold. */
export function piiWriteOf({ pii, savedSettings }: { pii: PiiJudge; savedSettings: unknown }): {
  evaluatorType: string;
  settings: Record<string, unknown>;
  engine: EvaluatorEngine;
} {
  const settings = {
    ...recordOf(savedSettings),
    entities: Object.fromEntries(
      PII_ENTITY_CHOICES.map(({ key }) => [key, pii.entities.includes(key)]),
    ),
    min_threshold: pii.minThreshold,
  };
  return {
    evaluatorType: PII_DETECTION_EVALUATOR,
    settings,
    engine: { kind: "specialised", evaluatorType: PII_DETECTION_EVALUATOR },
  };
}

/** The variables PII detection reads: it joins the input and the output (ADR-213). */
const PII_VARIABLES = ["input", "output"] as const;

/** What stops a PII judge from saving; an empty list saves. */
export function piiJudgeIssuesOf({
  pii,
  variables,
  unavailableReason,
}: {
  pii: PiiJudge;
  variables: readonly string[];
  /** Why the PII model cannot run for this project, when it cannot. */
  unavailableReason?: string | undefined;
}): string[] {
  const issues: string[] = [];
  if (unavailableReason) issues.push(`PII detection cannot run here. ${unavailableReason}`);
  if (pii.entities.length === 0) issues.push("Pick at least one kind of personal data to find.");
  if (!(pii.minThreshold >= 0 && pii.minThreshold <= 1)) {
    issues.push("The confidence is a number from 0 to 1.");
  }
  if (!PII_VARIABLES.some((name) => variables.includes(name))) {
    issues.push(
      "PII detection reads input and output. Select at least one of them in What to evaluate.",
    );
  }
  return issues;
}

/** The project's PII redaction level, as Data privacy names it. */
export type PiiRedactionLevel = "DISABLED" | "ESSENTIAL" | "STRICT";

/** The note under the PII body: what Data privacy already does with personal data. */
export type PiiRedactionNote = Readonly<{
  tone: "offer" | "partial" | "on";
  title: string;
  description: string;
}>;

/** The note the project's level reads as. */
export function piiRedactionNoteOf(level: PiiRedactionLevel): PiiRedactionNote {
  switch (level) {
    case "DISABLED":
      return {
        tone: "offer",
        title: "PII redaction is off for this project.",
        description:
          "Redaction replaces personal data as traces arrive, before it is stored. Essential covers emails, phone numbers, card numbers and IDs; Strict also covers names and addresses.",
      };
    case "ESSENTIAL":
      return {
        tone: "partial",
        title: "Essential PII redaction is on.",
        description:
          "Emails, phone numbers, card numbers and IDs are replaced before traces are stored. Person names and addresses are kept as sent; Strict redacts those too.",
      };
    case "STRICT":
      return {
        tone: "on",
        title: "PII redaction is on.",
        description:
          "Stored traces hold markers such as [PERSON] or [EMAIL_ADDRESS] in place of the values. Each marker still counts as found.",
      };
  }
}
