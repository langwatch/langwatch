import type { PromptApi } from "@langwatch/prompt-contract";

import {
  SignUpDecisionPromptChannel,
  type SignUpDecisionPromptSource,
  type SignUpDecisionPromptText,
} from "../sign-up-decision-prompt.channel.ts";

/** Reads the tagged version through prompt's own API, in this process; bound, not a peer (§5). */
export class HttpSignUpDecisionPromptChannel extends SignUpDecisionPromptChannel {
  static create({
    prompts,
  }: {
    prompts: Pick<PromptApi, "findByIdOrHandle">;
  }): HttpSignUpDecisionPromptChannel {
    return new HttpSignUpDecisionPromptChannel(prompts);
  }

  private constructor(private readonly prompts: Pick<PromptApi, "findByIdOrHandle">) {
    super();
  }

  async read({
    projectId,
    handle,
    tag,
  }: SignUpDecisionPromptSource): Promise<SignUpDecisionPromptText> {
    const found = await this.prompts.findByIdOrHandle({ idOrHandle: handle, projectId, tag });
    if (!found) return { kind: "missing" };
    return { kind: "found", text: found.prompt, version: found.version };
  }
}
