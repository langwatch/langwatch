/**
 * Where Google DLP processes an inspection: an EU region under EU residency, else `global`.
 * @see modules/data-privacy/specs/google-dlp-eu-residency.feature
 */

/** The Netherlands region, an EU location Sensitive Data Protection inspects content in. */
export const GOOGLE_DLP_EU_LOCATION = "europe-west4";

export function googleDlpLocationOf(residency: "any" | "eu"): string {
  return residency === "eu" ? GOOGLE_DLP_EU_LOCATION : "global";
}
