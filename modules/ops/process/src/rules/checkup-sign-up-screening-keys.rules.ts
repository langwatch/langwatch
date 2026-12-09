/**
 * The sign-up screening keys row (ADR-223 v19): each AI gateway key's state, never the key.
 * Spec: specs/self-hosting/checkup/checkup.feature
 */
import { CHECKUP_DOCS, type CheckVerdict } from "@langwatch/ops-contract";
import type {
  SignUpScreeningGatewayKeysCheck,
  SignUpScreeningGatewayKeyState,
} from "@langwatch/organization-contract";

const SIGN_UP_KEY_NAMES = {
  signUps: "SIGN_UP_SCREENING_GATEWAY_KEY",
  companies: "SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY",
} as const;

const KEY_STATE_WORDS: Readonly<Record<SignUpScreeningGatewayKeyState, string>> = {
  valid: "is set and allows the sign-up-screening model",
  not_set: "is not set",
  invalid: "is refused by the AI gateway",
  no_model: "is accepted but does not allow the sign-up-screening model",
  unreachable: "could not be checked",
};

/**
 * Off with no key: not checked. A missing company key passes with a caveat, as the runtime only
 * warns of it; any other key unset, refused or without the alias fails.
 */
export function signUpScreeningKeysVerdict({
  modelRequested,
  keys,
}: SignUpScreeningGatewayKeysCheck): CheckVerdict {
  const named = [
    { name: SIGN_UP_KEY_NAMES.signUps, state: keys.signUps },
    { name: SIGN_UP_KEY_NAMES.companies, state: keys.companies },
  ];
  const neitherSet = named.every(({ state }) => state === "not_set");
  if (!modelRequested && neitherSet) {
    return {
      outcome: "unchecked",
      detail: "The sign-up screening model is off here, so no gateway key is needed.",
    };
  }
  const problems = named.filter(
    ({ name, state }) =>
      state === "invalid" ||
      state === "no_model" ||
      (state === "not_set" && name !== SIGN_UP_KEY_NAMES.companies),
  );
  if (problems.length > 0) {
    return {
      outcome: "refused",
      code: "checkup_sign_up_screening_keys",
      detail: problems.map(({ name, state }) => `${name} ${KEY_STATE_WORDS[state]}.`).join(" "),
      fix: "Mint each key in the screening prompt project with the alias sign-up-screening and traceContent structural, set the secret and restart.",
      docsPath: CHECKUP_DOCS.signUpScreening,
    };
  }
  const unreachable = named.filter(({ state }) => state === "unreachable");
  if (unreachable.length > 0) {
    return {
      outcome: "unchecked",
      detail: `The AI gateway did not answer for ${unreachable.map(({ name }) => name).join(" and ")}.`,
    };
  }
  const caveat =
    keys.companies === "not_set" ? " Company names get no model answer until it is set." : "";
  return {
    outcome: "verified",
    detail: `${named.map(({ name, state }) => `${name} ${KEY_STATE_WORDS[state]}.`).join(" ")}${caveat}`,
  };
}
