// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CreditsRanOutEmailProps } from "@langwatch/mail";

/** One "credits ran out" email, as billing hands it to the mail composition. */
export type CreditsRanOutEmail = CreditsRanOutEmailProps;

/** The credits ran out mail (ADR-250); the memory tier records what it was handed. */
export abstract class CreditsRanOutEmailChannel {
  abstract send(input: { to: string; email: CreditsRanOutEmail }): Promise<void>;
}
