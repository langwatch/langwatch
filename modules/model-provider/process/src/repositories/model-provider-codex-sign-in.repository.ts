/** The project's one live Codex device sign-in and who started it (ADR-002). */
export type PendingCodexSignIn = Readonly<{
  projectId: string;
  deviceAuthId: string;
  userCode: string;
  startedBy: string;
}>;

/** One live sign-in per project, gone when its lifetime ends or a poll spends it. */
export abstract class ModelProviderCodexSignInRepository {
  /** Replaces whatever sign-in the project held. */
  abstract save(input: PendingCodexSignIn & { ttlSeconds: number }): Promise<void>;
  /** The project's live sign-in; empty when none is held. */
  abstract findPending(input: { projectId: string }): Promise<PendingCodexSignIn[]>;
  /** Removes the sign-in only while it is still this code; true when this call removed it. */
  abstract spend(input: { projectId: string; deviceAuthId: string }): Promise<boolean>;
}
