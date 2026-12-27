import type {
  MonitorCreateInput,
  MonitorExecutionMode,
  MonitorPreviewEnableInput,
  MonitorSpendingPreview,
} from "@langwatch/monitor-contract";

import type { MonitorSaveService } from "./monitor-save.service.ts";
import type { MonitorService } from "./monitor.service.ts";

type MonitorSpendingServiceOptions = Readonly<{
  monitors: Pick<MonitorService, "getById" | "assertSwitchableOn">;
  saves: Pick<MonitorSaveService, "assertCreatable" | "assertPatchable">;
}>;

/**
 * What a write would switch on, read before it runs: a write that would be refused is refused here.
 * Spec: specs/langy/langy-spending-confirmation.feature
 */
export class MonitorSpendingService {
  static create(options: MonitorSpendingServiceOptions): MonitorSpendingService {
    return new MonitorSpendingService(options);
  }

  private constructor(private readonly options: MonitorSpendingServiceOptions) {}

  async previewCreate(input: MonitorCreateInput): Promise<MonitorSpendingPreview> {
    await this.options.saves.assertCreatable(input);
    return {
      name: input.name,
      starts: input.enabled !== false,
      dailyCapUsd: this.enforcedCapOf(input),
    };
  }

  async previewEnable(input: MonitorPreviewEnableInput): Promise<MonitorSpendingPreview> {
    const { id, projectId, changes } = input;
    const monitor = await this.options.monitors.getById({ id, projectId });
    if (monitor.enabled) return { name: monitor.name, starts: false, dailyCapUsd: null };
    if (changes) await this.options.saves.assertPatchable({ id, projectId, changes });
    else await this.options.monitors.assertSwitchableOn({ id, projectId });
    return {
      name: monitor.name,
      starts: true,
      dailyCapUsd: this.enforcedCapOf({
        executionMode: changes?.executionMode ?? monitor.executionMode,
        dailyCapUsd: changes?.dailyCapUsd === undefined ? monitor.dailyCapUsd : changes.dailyCapUsd,
      }),
    };
  }

  /**
   * The cap as the runner applies it: only runs on live traffic are stopped, never a guardrail or
   * a manual run. ADR-275.
   */
  private enforcedCapOf({
    executionMode,
    dailyCapUsd,
  }: {
    executionMode: MonitorExecutionMode;
    dailyCapUsd?: number | null | undefined;
  }): number | null {
    if (!dailyCapUsd || executionMode !== "ON_MESSAGE") return null;
    return dailyCapUsd;
  }
}
