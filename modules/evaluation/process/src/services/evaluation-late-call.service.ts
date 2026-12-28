import {
  type EvaluateAnswer,
  EvaluationResponseTimeoutError,
  type PlainJsonEvaluateCall,
} from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";

import type {
  EvaluationLateCallRepository,
  LateCallState,
} from "../repositories/evaluation-late-call.repository.ts";
import {
  LATE_CALL_ANSWER_TTL_MS,
  LATE_CALL_MARK_TTL_MS,
  LATE_CALL_POLL_MS,
  LATE_CALL_RENEW_MS,
  LATE_CALL_STORE_WAIT_MS,
  PLAIN_JSON_WAIT_MS,
  keepsLateAnswer,
  lateCallKey,
  tracksLateCall,
} from "../rules/evaluate-call-repeat.rules.ts";

const logger = createLogger("langwatch:evaluation:late-call");

const STOPPED_WAITING = Symbol("the plain JSON caller stopped waiting");

/** Mints the late judge's holder: an id of its own, not the evaluation it records. */
const HOLDER_KSUID_PREFIX = "eval";

const NONE = { kind: "none" } as const;

type Joined<A> =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "answered"; answer: A }>
  | Readonly<{ kind: "still_running" }>;

type Read = LateCallState | Readonly<{ kind: "unreadable" }>;

/**
 * A plain JSON evaluate call's answer within its wait, else a 504 while the judge goes on. A
 * resend of the same call gets that judge's verdict, or the same 504, instead of a second judge.
 * The marks are best effort: a store that fails or stalls on the first read reads as no mark.
 */
export class EvaluationLateCallService {
  static create({
    calls,
  }: Readonly<{ calls: EvaluationLateCallRepository }>): EvaluationLateCallService {
    return new EvaluationLateCallService(calls);
  }

  private constructor(private readonly calls: EvaluationLateCallRepository) {}

  async answer<A extends EvaluateAnswer>(call: PlainJsonEvaluateCall<A>): Promise<A> {
    const key = tracksLateCall(call) ? lateCallKey(call) : undefined;
    const spent = new AbortController();
    const timer = setTimeout(() => spent.abort(), PLAIN_JSON_WAIT_MS);
    try {
      const cut = AbortSignal.any([call.signal, spent.signal]);
      const earlier: Joined<A> = key ? await this.#join({ call, key, signal: cut }) : NONE;
      if (earlier.kind === "answered" && (await beforeSpent(call.beforeReplay, cut))) {
        return earlier.answer;
      }
      // Waiting for a judge that then failed spent part of this call's own 95 seconds.
      if (earlier.kind === "none") return await this.#judged({ call, key, spent: spent.signal });
    } finally {
      clearTimeout(timer);
    }
    throw new EvaluationResponseTimeoutError({ waitedMs: PLAIN_JSON_WAIT_MS });
  }

  /** Polled: the api process subscribes to no events, and only a resend ever waits here. */
  async #join<A extends EvaluateAnswer>({
    call: { projectId, replay },
    key,
    signal,
  }: {
    call: PlainJsonEvaluateCall<A>;
    key: string;
    signal: AbortSignal;
  }): Promise<Joined<A>> {
    const first = await this.#read({ key, projectId });
    if (first.kind === "unreadable") return NONE;
    let state: LateCallState = first;
    // Once a running judge was seen, a read that fails is no reason to start a second one.
    while (state.kind === "running") {
      if (!(await pause({ ms: LATE_CALL_POLL_MS, signal }))) return { kind: "still_running" };
      const next = await untilCut({ work: this.#read({ key, projectId }), signal });
      if (next === STOPPED_WAITING) return { kind: "still_running" };
      if (next.kind !== "unreadable") state = next;
    }
    // A cleared mark is a late judge that failed or did not judge: this call judges again.
    return state.kind === "answered" ? { kind: "answered", answer: replay(state.body) } : NONE;
  }

  /** The judge's answer before the wait is spent; past it, the judge is marked late and goes on. */
  async #judged<A extends EvaluateAnswer>({
    call: { projectId, signal, run },
    key,
    spent,
  }: {
    call: PlainJsonEvaluateCall<A>;
    key: string | undefined;
    spent: AbortSignal;
  }): Promise<A> {
    const own = new AbortController();
    const followCut = () => own.abort(signal.reason);
    if (signal.aborted) followCut();
    else signal.addEventListener("abort", followCut, { once: true });
    let waiting = true;
    const running = run({ signal: own.signal, callerWaiting: () => waiting });
    const stopped = new Promise<typeof STOPPED_WAITING>((resolve) => {
      if (spent.aborted) resolve(STOPPED_WAITING);
      else spent.addEventListener("abort", () => resolve(STOPPED_WAITING), { once: true });
    });

    const settled = await Promise.race([running, stopped]);
    if (settled !== STOPPED_WAITING) return settled;

    waiting = false;
    signal.removeEventListener("abort", followCut);
    const held = key ? await this.#mark({ key, projectId }) : undefined;
    const renewing = held
      ? this.#renewing({ key: held.key, holder: held.holder, projectId })
      : NOOP;
    void running.then(
      async (late) => {
        logger.info(
          { status: late.status },
          "evaluation finished after its caller stopped waiting",
        );
        await renewing();
        return (
          held &&
          this.#settle({ ...held, projectId, body: keepsLateAnswer(late) ? late.body : null })
        );
      },
      async (error: unknown) => {
        logger.error({ err: error }, "evaluation failed after its caller stopped waiting");
        await renewing();
        return held && this.#settle({ ...held, projectId, body: null });
      },
    );

    throw new EvaluationResponseTimeoutError({ waitedMs: PLAIN_JSON_WAIT_MS });
  }

  /** The call marked for this judge, unless another mark or a kept answer was already there. */
  async #mark({
    key,
    projectId,
  }: {
    key: string;
    projectId: string;
  }): Promise<Readonly<{ key: string; holder: string }> | undefined> {
    const holder = generate(HOLDER_KSUID_PREFIX).toString();
    const taken = await this.#store({
      projectId,
      what: "mark",
      write: () => this.calls.mark({ key, holder, ttlMs: LATE_CALL_MARK_TTL_MS }),
    });
    // A write that failed or stalled may still have landed: renewing writes it again if lost.
    return taken === false ? undefined : { key, holder };
  }

  /** Renews the mark while the judge runs; the returned function stops it once no renew is out. */
  #renewing({
    key,
    holder,
    projectId,
  }: {
    key: string;
    holder: string;
    projectId: string;
  }): () => Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let renewing = true;
    let out: Promise<unknown> = Promise.resolve();
    const renew = async () => {
      await this.#store({
        projectId,
        what: "renew",
        write: () => this.calls.renew({ key, holder, ttlMs: LATE_CALL_MARK_TTL_MS }),
      });
      if (renewing) next();
    };
    const next = () => {
      timer = setTimeout(() => {
        out = renew();
      }, LATE_CALL_RENEW_MS);
    };
    next();
    return async () => {
      renewing = false;
      clearTimeout(timer);
      await out;
    };
  }

  async #settle({
    key,
    holder,
    projectId,
    body,
  }: {
    key: string;
    holder: string;
    projectId: string;
    body: string | null;
  }): Promise<void> {
    await this.#store({
      projectId,
      what: "settle",
      write: () => this.calls.settle({ key, holder, body, ttlMs: LATE_CALL_ANSWER_TTL_MS }),
    });
  }

  async #read({ key, projectId }: { key: string; projectId: string }): Promise<Read> {
    try {
      const read = await askStore(() => this.calls.read({ key }));
      return read.kind === "answered" ? read.value : { kind: "unreadable" };
    } catch (error) {
      logger.warn({ err: error, projectId }, "could not read a late evaluate call");
      return { kind: "unreadable" };
    }
  }

  async #store<T>({
    projectId,
    what,
    write,
  }: {
    projectId: string;
    what: "mark" | "renew" | "settle";
    write: () => Promise<T>;
  }): Promise<T | "not_stored"> {
    try {
      const written = await askStore(write);
      return written.kind === "answered" ? written.value : "not_stored";
    } catch (error) {
      logger.warn({ err: error, projectId }, `could not ${what} a late evaluate call`);
      return "not_stored";
    }
  }
}

const NOOP = (): Promise<void> => Promise.resolve();

/** The work's answer, unless the signal ends the wait first: a read never outlasts the 95 s. */
async function untilCut<T>({
  work,
  signal,
}: Readonly<{ work: Promise<T>; signal: AbortSignal }>): Promise<T | typeof STOPPED_WAITING> {
  if (signal.aborted) return STOPPED_WAITING;
  let onCut: (() => void) | undefined;
  const cut = new Promise<typeof STOPPED_WAITING>((resolve) => {
    onCut = () => resolve(STOPPED_WAITING);
    signal.addEventListener("abort", onCut, { once: true });
  });
  try {
    return await Promise.race([work, cut]);
  } finally {
    if (onCut) signal.removeEventListener("abort", onCut);
  }
}

type StoreAnswer<T> = Readonly<{ kind: "answered"; value: T }> | Readonly<{ kind: "stalled" }>;

/** The store's answer, or that it took longer than it may: like `failsClosedInTime`. */
async function askStore<T>(ask: () => Promise<T>): Promise<StoreAnswer<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<StoreAnswer<T>>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "stalled" }), LATE_CALL_STORE_WAIT_MS);
  });
  try {
    return await Promise.race([
      ask().then((value) => ({ kind: "answered", value }) as const),
      stalled,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** True once `ask` settles, false when the wait is spent first; a refusal still throws. */
async function beforeSpent(ask: () => Promise<void>, spent: AbortSignal): Promise<boolean> {
  if (spent.aborted) return false;
  const asked = ask();
  let onSpent: (() => void) | undefined;
  const ended = new Promise<false>((resolve) => {
    onSpent = () => resolve(false);
    spent.addEventListener("abort", onSpent, { once: true });
  });
  try {
    const first = await Promise.race([asked.then(() => true as const), ended]);
    // Nobody reads a refusal that lands after the 504: it must not end the process.
    if (!first) asked.catch(() => undefined);
    return first;
  } finally {
    if (onSpent) spent.removeEventListener("abort", onSpent);
  }
}

/** Waits `ms`; false when the signal ended the wait first. */
function pause({ ms, signal }: { ms: number; signal: AbortSignal }): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const stop = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}
