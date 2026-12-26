/**
 * What an organization's PII checks (evaluators, guardrails, /v1/pii) cost it, and their monthly
 * maximum. Spec: modules/data-privacy/specs/pii-checks-monthly-maximum.feature
 */

/** The maximum of an organization staff set none for, per UTC month at list price. */
export const PII_CHECKS_DEFAULT_MAXIMUM_NANO_USD = 100_000_000_000;

/** The share of the maximum at which admins and operators hear early. */
export const PII_CHECKS_WARNING_SHARE = 0.8;

/**
 * `charged` once an admin accepted the price: `by` names the first acceptance, for checks or for
 * the whole organization. `kept_free` by staff up to the maximum. `licensed`: self-hosted.
 */
export type PiiCheckTerms = Readonly<{
  terms:
    | Readonly<{ kind: "not_accepted" }>
    | Readonly<{ kind: "charged"; by: "checks_price" | "organization_price"; since: number }>
    | Readonly<{ kind: "kept_free" }>
    | Readonly<{ kind: "licensed" }>;
  /** The most its checks may use in a UTC month at list price; null when licensed. */
  monthlyMaximumNanoUsd: number | null;
  /** This UTC month's use at list price; null when licensed or unreadable. */
  usedNanoUsd: number | null;
  /** When paused checks run again, epoch ms; null while they run. */
  pausedUntil: number | null;
}>;

/** What staff set, in place of what they set before; `none` takes it away. */
export type PiiCheckTermsWrite = Readonly<{ organizationId: string }> &
  (
    | Readonly<{ kind: "kept_free"; monthlyMaximumUsd: number }>
    | Readonly<{ kind: "maximum"; monthlyMaximumUsd: number }>
    | Readonly<{ kind: "none" }>
  );
