import { HumanCheckFailedError, HumanCheckUnavailableError } from "@langwatch/auth-contract";
import type { OrganizationHumanCheck } from "@langwatch/organization-contract";

import { HumanCheckChannel, type HumanCheckPurpose } from "../human-check.channel.ts";

type Asked = OrganizationHumanCheck & Readonly<{ purpose: HumanCheckPurpose }>;

/** Answers as auth would for one deployment, and records every ask for a test to read back. */
export class MemoryHumanCheckChannel extends HumanCheckChannel {
  readonly asked: Asked[] = [];

  private constructor(private readonly answer: "passes" | "fails" | "unavailable") {
    super();
  }

  static create({
    answer = "passes",
  }: { answer?: "passes" | "fails" | "unavailable" } = {}): MemoryHumanCheckChannel {
    return new MemoryHumanCheckChannel(answer);
  }

  async assertPassed(input: Asked): Promise<void> {
    this.asked.push(input);
    if (this.answer === "fails") throw new HumanCheckFailedError({ reason: "failed" });
    if (this.answer === "unavailable") throw new HumanCheckUnavailableError();
  }
}
