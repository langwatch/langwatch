/** An open socket's access, asked again by whoever is about to send it something (ADR-272). */
import { createLogger } from "@langwatch/observability";

import {
  isHandledRefusal,
  OPEN_ACCESS_CHECK_LIMIT_MS,
  OPEN_ACCESS_MAX_AGE_MS,
} from "./open-access.ts";

const logger = createLogger("langwatch:api:open-socket");

type OpenSocketAccessOptions = Readonly<{
  /** Resolves while the caller is still let in; rejects with the refusal, or with a failure. */
  askAgain: () => Promise<void>;
  path: string;
  now?: () => number;
}>;

/** One socket's access. An answer counts for as long as a live page's; a refusal is final. */
export class OpenSocketAccess {
  #answeredAt: number;
  #refusal: Error | null = null;
  #asking: Promise<Error | null> | undefined;

  /** Made once the door let the socket in, which is its first answer. */
  static create({ now = Date.now, ...options }: OpenSocketAccessOptions): OpenSocketAccess {
    return new OpenSocketAccess({ ...options, now });
  }

  private constructor(private readonly options: Required<OpenSocketAccessOptions>) {
    this.#answeredAt = options.now();
  }

  /** Why the socket may be sent nothing more, or null while it may. */
  async findRefusal(): Promise<Error | null> {
    if (this.#refusal) return this.#refusal;
    if (this.options.now() - this.#answeredAt < OPEN_ACCESS_MAX_AGE_MS) return null;
    this.#asking ??= this.#ask().finally(() => {
      this.#asking = undefined;
    });

    return this.#asking;
  }

  async #ask(): Promise<Error | null> {
    try {
      await this.#askWithinLimit();
    } catch (failure) {
      if (isHandledRefusal(failure)) {
        this.#refusal = failure;
        return failure;
      }
      logger.warn(
        { error: failure, path: this.options.path },
        "an open socket's access could not be checked; its last answer stands until the next check",
      );
    }
    this.#answeredAt = this.options.now();

    return null;
  }

  async #askWithinLimit(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer within ${OPEN_ACCESS_CHECK_LIMIT_MS} ms`)),
        OPEN_ACCESS_CHECK_LIMIT_MS,
      );
      timer.unref();
    });
    try {
      await Promise.race([this.options.askAgain(), limit]);
    } finally {
      clearTimeout(timer);
    }
  }
}
