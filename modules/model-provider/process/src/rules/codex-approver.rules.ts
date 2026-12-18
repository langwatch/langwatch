/** Whether a Codex approval may be stored, and why not when it may not (ADR-002). */
export type CodexApproverVerdict = "match" | "other_account" | "starter_unconfirmed";

/**
 * The approving OpenAI account is the starter when both emails are present and equal ignoring
 * case and the issuer does not deny its own; the starter's email must also be confirmed, or the
 * install has no email to confirm it with (ADR-220 decision 8).
 */
export function codexApproverVerdict(input: {
  approverEmail: string;
  approverEmailUnverified: boolean;
  starterEmail: string | null;
  starterEmailConfirmed: boolean;
}): CodexApproverVerdict {
  const approver = input.approverEmail.trim().toLowerCase();
  const starter = (input.starterEmail ?? "").trim().toLowerCase();

  if (approver.length === 0 || input.approverEmailUnverified) return "other_account";
  if (starter.length === 0 || approver !== starter) return "other_account";

  return input.starterEmailConfirmed ? "match" : "starter_unconfirmed";
}
