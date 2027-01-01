import {
  monitorNameAvailabilityInputSchema,
  type MonitorNameAvailabilityInput,
} from "@langwatch/monitor-contract";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";

type MonitorNameServiceOptions = Readonly<{
  repository: Pick<MonitorRepository, "findIdByName">;
}>;

/** A monitor's name is unique in its project. */
export class MonitorNameService {
  static create(options: MonitorNameServiceOptions): MonitorNameService {
    return new MonitorNameService(options);
  }

  private constructor(private readonly options: MonitorNameServiceOptions) {}

  async isAvailable(input: MonitorNameAvailabilityInput): Promise<{ available: boolean }> {
    const parsed = monitorNameAvailabilityInputSchema.parse(input);
    const holder = await this.options.repository.findIdByName(parsed);

    return { available: holder === undefined || holder === parsed.checkId };
  }

  /** The name itself while it is free, else the first free one with a number after it. */
  async firstFree({ projectId, name }: { projectId: string; name: string }): Promise<string> {
    if (await this.isFree({ projectId, name })) return name;

    let suffix = 2;

    while (!(await this.isFree({ projectId, name: `${name} (${suffix})` }))) {
      suffix += 1;
    }

    return `${name} (${suffix})`;
  }

  private async isFree(input: { projectId: string; name: string }): Promise<boolean> {
    return (await this.options.repository.findIdByName(input)) === undefined;
  }
}
