/** Where the screening's question words are kept: a prompt in our project, by handle and tag. */
export type SignUpDecisionPromptSource = Readonly<{
  projectId: string;
  handle: string;
  tag: string;
}>;

/** The tagged version's text and number, or that the tag names no version of that prompt. */
export type SignUpDecisionPromptText =
  | Readonly<{ kind: "found"; text: string; version: number }>
  | Readonly<{ kind: "missing" }>;

/** The versioned prompt holding the decision model's question (ADR-223 decision 6). */
export abstract class SignUpDecisionPromptChannel {
  abstract read(source: SignUpDecisionPromptSource): Promise<SignUpDecisionPromptText>;
}
