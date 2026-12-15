// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CreditsAutoTopUpEmailProps } from "@langwatch/mail";

import { CreditsAutoTopUpEmailChannel } from "../credits-auto-top-up-email.channel.ts";

/** Records each auto top-up email instead of sending it; a test may make sending fail. */
export class MemoryCreditsAutoTopUpEmailChannel extends CreditsAutoTopUpEmailChannel {
  readonly sent: { to: string; email: CreditsAutoTopUpEmailProps }[] = [];
  #failure: Error | null = null;

  private constructor() {
    super();
  }

  static create(): MemoryCreditsAutoTopUpEmailChannel {
    return new MemoryCreditsAutoTopUpEmailChannel();
  }

  failWith(error: Error): void {
    this.#failure = error;
  }

  async send(input: { to: string; email: CreditsAutoTopUpEmailProps }): Promise<void> {
    if (this.#failure) throw this.#failure;
    this.sent.push(input);
  }
}
