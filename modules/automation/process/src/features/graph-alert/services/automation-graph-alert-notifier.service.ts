import { ApiAutomationUnavailableError } from "@langwatch/automation-contract";

import {
  AutomationGraphNotifier,
  type GraphAlertDispatchInput,
  type GraphAlertDispatchResult,
} from "../../../channels/automation-graph-alert.channel.ts";
import type { AutomationNotificationDelivery } from "../../../channels/automation-notification-delivery.channel.ts";
import type {
  AutomationClock,
  AutomationRepositories,
} from "../../../repositories/automation.repositories.ts";
import type { AutomationHolds } from "../../../services/automation-owner-hold.service.ts";
import type { AutomationProviderRegistryService } from "../../../services/automation-provider-registry.service.ts";
import type { AutomationEmailCapService } from "../../runaway/services/email-cap.service.ts";
import { AutomationGraphDeliveryService } from "./automation-graph-delivery.service.ts";
import { GraphAlertDispatchService } from "./graph-alert-dispatch.service.ts";

/**
 * Main's graph-alert delivery (worker-automation-graph.composition.ts): no public
 * origin means no alert, since every alert links back to it, so it refuses by name.
 */
export class AutomationGraphAlertNotifierService extends AutomationGraphNotifier {
  static create(input: {
    /** The deployment's public origin; absent, every alert refuses. */
    publicBaseUrl: string | undefined;
    repositories: Pick<AutomationRepositories, "triggers" | "suppressions">;
    caps: Readonly<{ emailHourlyCap: number; tenantDailyCap: number }>;
    providers: AutomationProviderRegistryService;
    clock: AutomationClock;
    delivery: AutomationNotificationDelivery;
    emailCaps: AutomationEmailCapService;
    /** Whether the alert waits for its personal project's owner (ADR-272). */
    holds: Pick<AutomationHolds, "isHeld">;
  }): AutomationGraphAlertNotifierService {
    if (!input.publicBaseUrl) return new AutomationGraphAlertNotifierService(input.holds);

    return new AutomationGraphAlertNotifierService(
      input.holds,
      GraphAlertDispatchService.create({
        persistence: AutomationGraphDeliveryService.create(input.repositories),
        emailCaps: input.emailCaps,
        delivery: input.delivery,
        webhooks: input.providers.webhooks,
        clock: input.clock,
        emailHourlyCap: input.caps.emailHourlyCap,
        tenantDailyCap: input.caps.tenantDailyCap,
      }),
    );
  }

  private constructor(
    private readonly holds: Pick<AutomationHolds, "isHeld">,
    private readonly dispatcher?: GraphAlertDispatchService,
  ) {
    super();
  }

  async dispatch(input: GraphAlertDispatchInput): Promise<GraphAlertDispatchResult> {
    if (!this.dispatcher) throw new ApiAutomationUnavailableError("deliver graph alerts");
    if (await this.holds.isHeld(input.trigger)) {
      return { channel: "none", didSend: false, missingVariables: [], renderErrors: [] };
    }
    return this.dispatcher.dispatch(input);
  }
}
