/**
 * How a licence's managed key pays for a LangWatch models call (ADR-271 decisions 1 and 4).
 * Spec: specs/self-hosting/connected-services/managed-models-provider.feature
 */
import {
  type LangwatchModelsDoorAnswer,
  refusal,
  unreleasedAnswer,
} from "./langwatch-models-door-refusals.rules.ts";

/** Whether a key is a licence's managed key, and whether its licence names managed models. */
export type LicenceStanding = "none" | "entitled" | "not_entitled";

/** A licence without managed models reaches no LangWatch model (ADR-156 section 4). */
const NOT_ENTITLED = refusal(
  403,
  "connect_service_not_entitled",
  "this license does not include managed models",
);

/**
 * An entitled licence is paid by its contract, as a model call, so the free allowance is never
 * drawn; one without the entitlement is refused; an unread standing is a retry, never free; any
 * other key goes on to the release flag and the payer (`null`).
 */
export function licencePaymentOf(
  standing: LicenceStanding | undefined,
):
  | Readonly<{ outcome: "refused"; answer: LangwatchModelsDoorAnswer }>
  | Readonly<{ outcome: "paid"; billedAs: "model_call" }>
  | Readonly<{ outcome: "not_licence" }> {
  switch (standing) {
    case undefined:
      return { outcome: "refused", answer: unreleasedAnswer(undefined) };
    case "not_entitled":
      return { outcome: "refused", answer: NOT_ENTITLED };
    case "entitled":
      return { outcome: "paid", billedAs: "model_call" };
    case "none":
      return { outcome: "not_licence" };
  }
}
