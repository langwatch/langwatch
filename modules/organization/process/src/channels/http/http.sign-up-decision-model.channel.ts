import type {
  ModelProviderApi,
  ModelProviderPlatformGeneration,
  PlatformFeatureKey,
} from "@langwatch/model-provider-contract";

import {
  SignUpDecisionModelChannel,
  type SignUpDecisionModelQuestion,
} from "../sign-up-decision-model.channel.ts";

/** The platform feature key model-provider declares for the sign-up screening. */
export const SIGN_UP_SCREENING_FEATURE_KEY: PlatformFeatureKey = "signup.screening";

/** Asks model-provider, bound rather than a peer, so model-provider may depend back (§5). */
export class HttpSignUpDecisionModelChannel extends SignUpDecisionModelChannel {
  static create({
    models,
  }: {
    models: Pick<ModelProviderApi, "generatePlatformStructured">;
  }): HttpSignUpDecisionModelChannel {
    return new HttpSignUpDecisionModelChannel(models);
  }

  private constructor(
    private readonly models: Pick<ModelProviderApi, "generatePlatformStructured">,
  ) {
    super();
  }

  ask(question: SignUpDecisionModelQuestion): Promise<ModelProviderPlatformGeneration> {
    return this.models.generatePlatformStructured({
      featureKey: SIGN_UP_SCREENING_FEATURE_KEY,
      ...question,
    });
  }
}
