/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * One suite over both decision-model channels: the memory twin the service tests use, and the
 * HTTP channel bound to `ModelProviderApi` as model-provider's contract declares it.
 */
import {
  findPlatformFeature,
  type ModelProviderApi,
  type ModelProviderPlatformGenerationInput,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { HttpSignUpDecisionModelChannel } from "../http/http.sign-up-decision-model.channel.ts";
import { MemorySignUpDecisionModelChannel } from "../memory/memory.sign-up-decision-model.channel.ts";
import type {
  SignUpDecisionModelChannel,
  SignUpDecisionModelQuestion,
} from "../sign-up-decision-model.channel.ts";

const ANSWER = { decision: "allow", reason: "ordinary_identity" } as const;

const QUESTION: SignUpDecisionModelQuestion = {
  system: "You screen new sign-ups.",
  prompt: JSON.stringify({ door: "email", signalIds: [], email: "sam@acme.example", name: null }),
  schema: z.object({ decision: z.enum(["allow", "refuse", "unsure"]), reason: z.string() }),
  timeoutMs: 2_000,
};

type Lane = Readonly<{
  channel: SignUpDecisionModelChannel;
  /** What reached the model: the timeout and the answer shape it was given. */
  received: () => Pick<SignUpDecisionModelQuestion, "schema" | "timeoutMs"> | undefined;
}>;

function memoryLane(): Lane {
  const channel = MemorySignUpDecisionModelChannel.create();
  channel.reply = async () => ({ outcome: "answered", object: ANSWER, model: "memory" });
  return { channel, received: () => channel.asked[0] };
}

/** model-provider as its contract reads: a key no platform feature declares is refused. */
function httpLane(): Lane & { inputs: ModelProviderPlatformGenerationInput[] } {
  const inputs: ModelProviderPlatformGenerationInput[] = [];
  const models: Pick<ModelProviderApi, "generatePlatformStructured"> = {
    generatePlatformStructured: async (input) => {
      inputs.push(input);
      if (!findPlatformFeature(input.featureKey)) throw new Error("unknown platform feature");
      return { outcome: "answered", object: input.schema.parse(ANSWER), model: "anthropic" };
    },
  };
  const channel = HttpSignUpDecisionModelChannel.create({ models });
  return { channel, inputs, received: () => inputs[0] };
}

describe.each([
  ["memory", memoryLane],
  ["http", httpLane],
] as const)("the %s sign-up decision model channel", (_name, lane) => {
  /** @scenario "The decision model runs on the platform's own key, the FAST platform model and no project" */
  it("answers the question's shape and passes its timeout through unchanged", async () => {
    const { channel, received } = lane();

    await expect(channel.ask(QUESTION)).resolves.toMatchObject({
      outcome: "answered",
      object: ANSWER,
    });
    expect(received()?.timeoutMs).toBe(2_000);
    expect(received()?.schema).toBe(QUESTION.schema);
  });
});

describe("the http sign-up decision model channel", () => {
  /** @scenario "The decision model runs on the platform's own key, the FAST platform model and no project" */
  it("asks the platform feature model-provider declares for the screening, on the fast role", async () => {
    const { channel, inputs } = httpLane();

    await channel.ask(QUESTION);

    expect(findPlatformFeature(inputs[0]?.featureKey ?? "")).toMatchObject({
      key: "signup.screening",
      role: "FAST",
    });
    expect(inputs[0]).toMatchObject({ system: QUESTION.system, prompt: QUESTION.prompt });
  });
});
