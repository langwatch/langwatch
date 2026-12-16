// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CreditsAutoTopUpEmailProps } from "@langwatch/mail";

/** The auto top-up mail (ADR-253); the memory tier records what it was handed. */
export abstract class CreditsAutoTopUpEmailChannel {
  abstract send(input: { to: string; email: CreditsAutoTopUpEmailProps }): Promise<void>;
}
