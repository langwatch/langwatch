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
  /** Takes the project's completion claim unless another holder has it; true when taken. */
  abstract claimCompletion(input: {
    projectId: string;
    holder: string;
    ttlSeconds: number;
  }): Promise<boolean>;
  /** Whether this holder still has the project's completion claim. */
  abstract holdsCompletion(input: { projectId: string; holder: string }): Promise<boolean>;
  /** Gives the claim back, only while this holder still has it. */
  abstract releaseCompletion(input: { projectId: string; holder: string }): Promise<void>;
}
