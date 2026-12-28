// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignal, NurturingSignalOf } from "@langwatch/enterprise-nurturing-contract";

import type { PostHogChannel } from "../channels/posthog.channel.ts";
import { isCodingOrAppSignal } from "../rules/nurturing-coding-delivery.rules.ts";
import {
  fireGuidedOnboardingPostHog,
  fireOnboardingVariantAssignedPostHog,
} from "../rules/nurturing-guided-onboarding-service.rules.ts";
import { fireOnlineEvaluationCappedPostHog } from "../rules/nurturing-online-evaluation-capped.rules.ts";
import { firePiiChecksMaximumPostHog } from "../rules/nurturing-pii-checks-maximum.rules.ts";
import {
  activationTrackInput,
  evaluationsCompletedEvent,
} from "../rules/nurturing-posthog-activation.rules.ts";
import { fireScenarioRunCapPostHog } from "../rules/nurturing-scenario-run-cap.rules.ts";
import {
  fireOrganizationCreated,
  websiteVisitAlias,
} from "../rules/nurturing-signup-identification-service.rules.ts";
import { fireSubscriptionStarted } from "../rules/nurturing-subscription-sync-service.rules.ts";
import { isoOf } from "../rules/nurturing-time.rules.ts";

/** What a recorded signal tells PostHog, as main's trackServerEvent told it. */
export class NurturingPostHogDeliveryService {
  private constructor(private readonly posthog: PostHogChannel) {}

  static create(posthog: PostHogChannel): NurturingPostHogDeliveryService {
    return new NurturingPostHogDeliveryService(posthog);
  }

  /** Throws what the channel throws: the delivery that called it decides what a failure costs. */
  send(signal: NurturingSignal): void {
    const posthog = this.posthog;
    // The coding-agent and app-open signals go to Customer.io only.
    if (isCodingOrAppSignal(signal)) return;
    const track = ({
      userId,
      event,
      properties,
    }: {
      userId: string;
      event: string;
      properties?: Record<string, unknown>;
    }) =>
      posthog.track({
        userId,
        event,
        properties: {
          ...properties,
          ...("projectId" in signal ? { projectId: signal.projectId } : {}),
        },
      });
    switch (signal.kind) {
      case "guided_onboarding_paths":
      case "guided_onboarding_progress":
        return this.guidedOnboarding(signal);
      case "onboarding_variant_assigned":
        return posthog.track(fireOnboardingVariantAssignedPostHog(signal));
      case "scenario_created":
      case "scenario_run_succeeded":
      case "first_trace_integrated":
      case "project_active_day":
      case "insight_acted":
        return track(activationTrackInput(signal));
      case "experiment_ran":
      case "evaluation_ran":
        return track({ userId: signal.userId, event: "evaluation_ran" });
      case "evaluation_completed":
        return track(evaluationsCompletedEvent(signal));
      case "user_registered":
        return track({ userId: signal.userId, event: "signed_up" });
      case "user_created":
        return posthog.identify({
          userId: signal.userId,
          properties: { created_at: isoOf(signal.occurredAt) },
        });
      case "signed_up":
        websiteVisitAlias(signal).forEach((alias) => posthog.alias(alias));
        return posthog.track(fireOrganizationCreated(signal));
      case "team_member_invited":
        return track({
          userId: signal.userId,
          event: "team_member_invited",
          properties: { inviteCount: signal.roles.length },
        });
      case "subscription_started":
        return fireSubscriptionStarted(signal).forEach((event) => posthog.track(event));
      case "checkout_completed":
        return this.checkoutCompleted(signal);
      case "credits_purchased":
        return this.creditsPurchased(signal);
      case "scenario_runs_threshold_reached":
      case "scenario_run_grace_ended":
        return fireScenarioRunCapPostHog(signal).forEach((event) => posthog.track(event));
      case "online_evaluation_capped":
        return fireOnlineEvaluationCappedPostHog(signal).forEach((event) => posthog.track(event));
      case "pii_checks_maximum_noticed":
        return firePiiChecksMaximumPostHog(signal).forEach((event) => posthog.track(event));
      default:
        return;
    }
  }

  private guidedOnboarding(
    signal: NurturingSignalOf<"guided_onboarding_paths" | "guided_onboarding_progress">,
  ): void {
    const { userId, organizationId, event } = signal;
    const rest =
      signal.kind === "guided_onboarding_progress"
        ? {
            payload: signal.payload,
            paths: signal.state.paths,
            currentPath: signal.state.currentPath,
          }
        : { payload: signal.payload ?? {}, paths: signal.paths, currentPath: undefined };
    this.posthog.track(fireGuidedOnboardingPostHog({ userId, organizationId, event, ...rest }));
  }

  /** A paid credits purchase, as the buyer's event on the organization's group (ADR-250). */
  private creditsPurchased(signal: NurturingSignalOf<"credits_purchased">): void {
    const { organizationId, userId, purchaseId, chargedAmountMinor, chargedCurrency } = signal;
    this.posthog.track({
      userId: userId ?? organizationId,
      event: "credits_purchased",
      properties: {
        purchaseId,
        amountUsd: signal.amountUsdCents / 100,
        chargedAmountMinor,
        chargedCurrency,
        $groups: { organization: organizationId },
      },
    });
  }

  /** Main's checkout webhook: the organization's event, then its group properties. */
  private checkoutCompleted(signal: NurturingSignalOf<"checkout_completed">): void {
    const { organizationId, subscriptionId } = signal;
    this.posthog.track({
      userId: organizationId,
      event: "subscription_created",
      properties: { subscriptionId, $groups: { organization: organizationId } },
    });
    this.posthog.groupIdentify({
      groupType: "organization",
      groupKey: organizationId,
      properties: { subscriptionCreatedAt: signal.checkoutCreatedAt, hasActiveSubscription: true },
    });
  }
}
