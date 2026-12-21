import { Config, type ConfigOf, isSaas } from "@langwatch/config";

/** Whether this is the hosted product, which with the card's flag decides who is offered Models. */
export const onboardingConfig = Config.define(() => ({ isSaas }));

export type OnboardingServerConfig = ConfigOf<typeof onboardingConfig>;
