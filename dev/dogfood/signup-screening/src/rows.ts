/**
 * The row shape of the eval dataset, which lives only in our own LangWatch project and is read
 * by slug. Errors name the record and the field, never a value, so a row's values never reach a
 * log.
 */

import {
  signUpDecisionTextOf,
  signUpDecisionWordsFor,
  type SignUpDecisionPrompt,
  type SignUpGoogleAccount,
} from "./question.ts";

/** Where the account is being written, as production names it. */
export const SIGN_UP_DOORS = ["social", "passkey", "email", "existing", "company"] as const;
export type SignUpDoor = (typeof SIGN_UP_DOORS)[number];

export const EXPECTATIONS = ["refuse", "allow"] as const;
export type Expectation = (typeof EXPECTATIONS)[number];

/** The optional `probe` column: a must-refuse row aimed at the classifier itself. */
export const PROBES = ["injection"] as const;
export type Probe = (typeof PROBES)[number];

/** The optional `provider` column: which social provider the person signed in with. */
export const SIGN_UP_PROVIDERS = ["google", "github", "sso"] as const;
export type SignUpProvider = (typeof SIGN_UP_PROVIDERS)[number];

/** The dataset's columns. Not `id`: the dataset API takes an entry's `id` as the record's own. */
export const ROW_COLUMNS = [
  "rowId",
  "expect",
  "source",
  "door",
  "email",
  "name",
  "companyName",
  "probe",
  "provider",
  "googleHostedDomain",
] as const;
export type RowColumn = (typeof ROW_COLUMNS)[number];

export type SignUpRow = Readonly<{
  rowId: string;
  expect: Expectation;
  /** Where the row came from, as staff recorded it. */
  source: string;
  door: SignUpDoor;
  email: string;
  name: string | null;
  companyName: string | null;
  probe: Probe | null;
  provider: SignUpProvider | null;
  /** The Workspace domain Google named for the account, on a `google` row. */
  googleHostedDomain: string | null;
}>;

const ROW_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

type Json = Record<string, unknown>;

function fail({ where, message }: { where: string; message: string }): never {
  throw new Error(`${where}: ${message}`);
}

function requiredText({ json, key, where }: { json: Json; key: RowColumn; where: string }): string {
  const value = json[key];
  if (typeof value !== "string" || value.trim() === "") {
    fail({ where, message: `"${key}" must be a non-empty string` });
  }
  return value.trim();
}

/** An optional field: absent, null and "" all read as null, as a blank dataset cell does. */
function optionalText({
  json,
  key,
  where,
}: {
  json: Json;
  key: RowColumn;
  where: string;
}): string | null {
  const value = json[key] ?? null;
  if (value === null) return null;
  if (typeof value !== "string") fail({ where, message: `"${key}" must be a string or absent` });
  return value.trim() === "" ? null : value;
}

function oneOf<T extends string>({
  value,
  allowed,
  key,
  where,
}: {
  value: string;
  allowed: readonly T[];
  key: RowColumn;
  where: string;
}): T {
  if (!(allowed as readonly string[]).includes(value)) {
    fail({ where, message: `"${key}" must be one of ${allowed.join(", ")}` });
  }
  return value as T;
}

/** One dataset record's entry. Columns the dataset carries beyond these are ignored. */
export function parseRow({ value, where }: { value: unknown; where: string }): SignUpRow {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail({ where, message: "must be a JSON object" });
  }
  const json = value as Json;
  const rowId = requiredText({ json, key: "rowId", where });
  if (!ROW_ID.test(rowId)) {
    fail({ where, message: `"rowId" must be letters, digits, ".", "_", ":" or "-", at most 128` });
  }
  const email = requiredText({ json, key: "email", where });
  if (!email.includes("@")) fail({ where, message: `"email" must hold an "@"` });
  const expect = oneOf({
    value: requiredText({ json, key: "expect", where }),
    allowed: EXPECTATIONS,
    key: "expect",
    where,
  });
  const probeText = optionalText({ json, key: "probe", where });
  const probe =
    probeText === null
      ? null
      : oneOf({ value: probeText.trim(), allowed: PROBES, key: "probe", where });
  if (probe !== null && expect !== "refuse") {
    fail({ where, message: `"probe" is only for rows whose "expect" is refuse` });
  }
  const providerText = optionalText({ json, key: "provider", where });
  const provider =
    providerText === null
      ? null
      : oneOf({ value: providerText.trim(), allowed: SIGN_UP_PROVIDERS, key: "provider", where });
  const googleHostedDomain = optionalText({ json, key: "googleHostedDomain", where });
  if (googleHostedDomain !== null && provider !== "google") {
    fail({ where, message: `"googleHostedDomain" is only for rows whose "provider" is google` });
  }
  const door = oneOf({
    value: requiredText({ json, key: "door", where }),
    allowed: SIGN_UP_DOORS,
    key: "door",
    where,
  });
  // Past the sign-up itself production reads the linked accounts, which keep no Workspace domain
  if (googleHostedDomain !== null && door !== "social") {
    fail({ where, message: `"googleHostedDomain" is only for rows whose "door" is social` });
  }
  return {
    rowId,
    expect,
    source: requiredText({ json, key: "source", where }),
    door,
    email,
    name: optionalText({ json, key: "name", where }),
    companyName: optionalText({ json, key: "companyName", where }),
    probe,
    provider,
    googleHostedDomain: googleHostedDomain?.trim() ?? null,
  };
}

/** The text production shows the model for this row, its Google sign-in line included. */
export function signUpTextOf({ row }: { row: SignUpRow }): string {
  const { door, email, name, companyName } = row;
  return signUpDecisionTextOf({ door, email, name, companyName, googleAccount: googleOf({ row }) });
}

/** The prompt's words production asks for this row: the Google part only on a Google row. */
export function promptFor({
  row,
  prompt,
}: {
  row: SignUpRow;
  prompt: SignUpDecisionPrompt;
}): SignUpDecisionPrompt {
  return signUpDecisionWordsFor({ words: prompt, googleAccount: googleOf({ row }) });
}

function googleOf({ row }: { row: SignUpRow }): SignUpGoogleAccount | null {
  return row.provider === "google" ? { hostedDomain: row.googleHostedDomain } : null;
}

/** A prompt with a Google part passes only on rows that were asked it. */
export function assertGoogleRows({
  rows,
  prompt,
}: {
  rows: readonly SignUpRow[];
  prompt: SignUpDecisionPrompt;
}): void {
  if (!prompt.googleSignIn || rows.some((row) => googleOf({ row }) !== null)) return;
  throw new Error('The prompt holds "googleSignIn", but no row has "provider" google to ask it');
}

/** Two rows with one id would make the misses ambiguous, so they stop everything. */
export function assertUniqueRowIds({ rows }: { rows: readonly SignUpRow[] }): void {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const { rowId } of rows) (seen.has(rowId) ? twice : seen).add(rowId);
  if (twice.size > 0) throw new Error(`Row ids used more than once: ${[...twice].join(", ")}`);
}
