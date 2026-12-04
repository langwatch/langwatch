/**
 * How the Ops users list shows an account's sign-up screening (ADR-219): the verdict's colour,
 * and whether staff may still settle it. Spec: specs/auth/sign-up-screening.feature
 */
import type { SignUpReview } from "@langwatch/organization-contract";

export type SignUpVerdictTag = Readonly<{ label: string; palette: "green" | "orange" | "red" }>;

/** Green allow, amber unsure, red refuse; an account only exists when watch let it in. */
export function verdictTagOf(review: Pick<SignUpReview, "decision">): SignUpVerdictTag {
  if (review.decision === "allow") return { label: "Allowed", palette: "green" };
  if (review.decision === "unsure") return { label: "Unsure", palette: "orange" };
  return { label: "Would refuse", palette: "red" };
}

/** Unsure and refused sign-ups stay open until staff accept or switch off the account. */
export function canSettle(review: SignUpReview | undefined): review is SignUpReview {
  return review !== undefined && review.decision !== "allow" && review.review === null;
}
