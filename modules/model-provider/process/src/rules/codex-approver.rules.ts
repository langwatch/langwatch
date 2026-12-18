/**
 * Whether the OpenAI account that approved a Codex code is the LangWatch user who started it
 * (ADR-002): both emails present and equal ignoring case, the LangWatch one confirmed, and the
 * issuer not denying its own.
 */
export function isCodexApproverTheStarter(input: {
  approverEmail: string;
  approverEmailUnverified: boolean;
  starterEmail: string | null;
  starterEmailVerified: boolean;
}): boolean {
  const approver = input.approverEmail.trim().toLowerCase();
  const starter = (input.starterEmail ?? "").trim().toLowerCase();

  if (approver.length === 0 || starter.length === 0) return false;
  if (input.approverEmailUnverified || !input.starterEmailVerified) return false;

  return approver === starter;
}
