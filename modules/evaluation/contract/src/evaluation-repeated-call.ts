/**
 * A plain JSON evaluate call that answered 504 while its judge went on: a resend of the same call
 * gets that judge's answer instead of starting a second one. Released SDKs send no key, so the
 * call's own content names it. @see ../../specs/evaluate-door-failure-modes.feature
 */

/** One evaluate answer as the door writes it. */
export type EvaluateAnswer = Readonly<{ status: number; body: string }>;

/** The judge's cut, and whether anyone still reads its answer. */
export type PlainJsonWait = Readonly<{ signal: AbortSignal; callerWaiting: () => boolean }>;

/** A plain JSON evaluate call, judged within its wait or answered by the judge already running. */
export type PlainJsonEvaluateCall<A extends EvaluateAnswer> = Readonly<{
  projectId: string;
  evaluatorSlug: string;
  asGuardrail: boolean;
  body: Readonly<Record<string, unknown>>;
  /** The body's declared size; an absent or large one is judged without telling resends apart. */
  bodyBytes?: number | undefined;
  /** The request's cut. */
  signal: AbortSignal;
  run: (wait: PlainJsonWait) => Promise<A>;
  /** Asked, while the wait lasts, before another call's answer is handed over. */
  beforeReplay: () => Promise<void>;
  /** This call's answer from the body another judge answered 200 with. */
  replay: (body: string) => A;
}>;
