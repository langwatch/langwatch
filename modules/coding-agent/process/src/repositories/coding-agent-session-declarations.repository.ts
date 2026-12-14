/** Private persistence port for the copy of each session's declarations LangWatchQL joins. */

/** One store the copy lives on, by a stable key: the shared one, or a private one. */
export type SessionDeclarationsTarget = Readonly<{
  key: string;
  organizationId?: string | undefined;
}>;

/** One slice of one source partition copied, or why not: too large is worth halving. */
export type SessionDeclarationsCopy =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: unknown; readonly isTooLarge: boolean };

export abstract class CodingAgentSessionDeclarationsRepository {
  /** Every store to fill, shared first; none where there is no ClickHouse. */
  abstract targets(): readonly SessionDeclarationsTarget[];

  /** The session events' partitions on the target, newest first. */
  abstract partitions(input: { target: SessionDeclarationsTarget }): Promise<string[]>;

  /**
   * Copies the declarations of one partition's sessions in slice `slice` of `slices` into the
   * copy. The copy keeps each row's latest version, so copying a slice again changes nothing.
   */
  abstract copy(input: {
    target: SessionDeclarationsTarget;
    partition: string;
    slice: number;
    slices: number;
  }): Promise<SessionDeclarationsCopy>;

  /** Whether the target carries the mark that its older rows are all copied. */
  abstract isFilled(input: { target: SessionDeclarationsTarget }): Promise<boolean>;

  /**
   * Deletes from the copy every trace deleted forever: a copy that read a trace's source rows
   * before its erasure can write them after the erasure cleared the copy. Idempotent.
   */
  abstract eraseDeletedTraces(input: { target: SessionDeclarationsTarget }): Promise<void>;

  /** Marks the target filled; marking it twice leaves one mark. */
  abstract markFilled(input: { target: SessionDeclarationsTarget }): Promise<void>;
}
