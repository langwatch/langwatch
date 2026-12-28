import type {
  AutomationQueryRefusalOutcome,
  AutomationQueryRefusalService,
} from "./automation-query-refusal.service.ts";

/** What a run tells of its query's fate: refused by the privacy settings, or read. */
export type AutomationQueryRefusals = Pick<AutomationQueryRefusalService, "record" | "clear">;

/**
 * The refusals the micro-batch reports to, bound once settlement's mailer and recipients are
 * composed. Unbound, a refusal waits: nothing is paused that could not be mailed about.
 */
export class AutomationQueryRefusalLateService implements AutomationQueryRefusals {
  static create(): AutomationQueryRefusalLateService {
    return new AutomationQueryRefusalLateService();
  }

  private bound: AutomationQueryRefusals | undefined;

  private constructor() {}

  bind(refusals: AutomationQueryRefusals): void {
    this.bound = refusals;
  }

  record(
    input: Parameters<AutomationQueryRefusals["record"]>[0],
  ): Promise<AutomationQueryRefusalOutcome> {
    return this.bound?.record(input) ?? Promise.resolve("waiting");
  }

  clear(input: Parameters<AutomationQueryRefusals["clear"]>[0]): Promise<void> {
    return this.bound?.clear(input) ?? Promise.resolve();
  }
}
