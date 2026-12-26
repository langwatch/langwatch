/**
 * A public file as read, or why it was not. `mediaType` is what the address answered, so only a
 * plain type name of it is ever put in a result.
 */
export type EvaluationMediaLinkRead =
  | Readonly<{ kind: "read"; mediaType: string; bytes: Uint8Array }>
  | Readonly<{ kind: "not_available" }>
  | Readonly<{ kind: "too_large" }>;

/** Reads the image or audio at a public address, for a judge asked about it (ADR-238). */
export interface EvaluationMediaLinkChannel {
  read(input: {
    url: string;
    maxBytes: number;
    signal?: AbortSignal | undefined;
  }): Promise<EvaluationMediaLinkRead>;
}
