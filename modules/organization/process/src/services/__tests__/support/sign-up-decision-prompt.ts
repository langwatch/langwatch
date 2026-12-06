/** The screening's versioned prompt for tests: in the memory channel, read by the real service. */
import { Temporal, type Instant } from "@langwatch/time";

import { MemorySignUpDecisionPromptChannel } from "../../../channels/memory/memory.sign-up-decision-prompt.channel.ts";
import { SignUpDecisionPromptService } from "../../sign-up-decision-prompt.service.ts";

export const PROMPT_SOURCE = {
  projectId: "project_screening",
  handle: "screening/account-question",
  tag: "production",
} as const;

/** The question's words a test prompt carries: placeholders, never the published wording. */
export const PROMPT_WORDS = {
  instructions: "Decide whether this sign-up is a real person or company.",
  options: [
    { name: "allow", description: "An ordinary person or company." },
    { name: "refuse", description: "Opened in bulk." },
  ],
};

/** A prompt service over a channel holding version 2 of the test prompt under its tag. */
export function screeningPrompt({
  reported = [],
  now = () => Temporal.Instant.from("2026-12-05T12:00:00Z"),
}: { reported?: unknown[]; now?: () => Instant } = {}) {
  const channel = MemorySignUpDecisionPromptChannel.create();
  channel.publish({ ...PROMPT_SOURCE, text: JSON.stringify(PROMPT_WORDS), version: 2 });
  const service = SignUpDecisionPromptService.create({
    channel,
    source: PROMPT_SOURCE,
    signals: { reportError: (failure) => reported.push(failure) },
    now,
  });
  return { channel, service };
}
