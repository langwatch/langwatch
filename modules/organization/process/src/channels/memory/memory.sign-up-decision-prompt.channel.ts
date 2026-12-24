import {
  SignUpDecisionPromptChannel,
  type SignUpDecisionPromptSource,
  type SignUpDecisionPromptText,
} from "../sign-up-decision-prompt.channel.ts";

type Published = Readonly<{ text: string; version: number }>;

/** Holds the versions a test published under a tag, records each read, and fails when told to. */
export class MemorySignUpDecisionPromptChannel extends SignUpDecisionPromptChannel {
  readonly asked: SignUpDecisionPromptSource[] = [];
  readonly #published = new Map<string, Published>();
  #failure: Error | null = null;
  #stalled: Promise<void> | null = null;
  #hangs = 0;

  private constructor() {
    super();
  }

  static create(): MemorySignUpDecisionPromptChannel {
    return new MemorySignUpDecisionPromptChannel();
  }

  publish({ text, version, ...source }: SignUpDecisionPromptSource & Published): void {
    this.#published.set(keyOf(source), { text, version });
  }

  unpublish(source: SignUpDecisionPromptSource): void {
    this.#published.delete(keyOf(source));
  }

  /** Set, every read fails with it, as the prompt module does in an outage; null reads again. */
  failWith(failure: Error | null): void {
    this.#failure = failure;
  }

  /** Holds every read until the returned release is called, as a slow prompt module would. */
  stall(): () => void {
    let release = () => {};
    this.#stalled = new Promise((resolve) => {
      release = resolve;
    });
    return () => {
      this.#stalled = null;
      release();
    };
  }

  /** The next read never settles, as a lookup on a stuck connection; later reads answer. */
  hangNext(): void {
    this.#hangs += 1;
  }

  async read(source: SignUpDecisionPromptSource): Promise<SignUpDecisionPromptText> {
    this.asked.push(source);
    if (this.#hangs > 0) {
      this.#hangs -= 1;
      return new Promise<never>(() => undefined);
    }
    if (this.#stalled) await this.#stalled;
    if (this.#failure) throw this.#failure;
    const published = this.#published.get(keyOf(source));
    return published ? { kind: "found", ...published } : { kind: "missing" };
  }
}

function keyOf({ projectId, handle, tag }: SignUpDecisionPromptSource): string {
  return JSON.stringify([projectId, handle, tag]);
}
