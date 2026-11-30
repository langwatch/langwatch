import { TraceOriginColumnRepository } from "../trace-origin-column.repository.ts";

/** A target that has the Origin column, or, given `present: false`, one goose has not reached. */
export class MemoryTraceOriginColumnRepository extends TraceOriginColumnRepository {
  private constructor(private readonly present: boolean) {
    super();
  }

  static create({ present = true }: { present?: boolean } = {}): MemoryTraceOriginColumnRepository {
    return new MemoryTraceOriginColumnRepository(present);
  }

  async hasOriginColumn(_input: { tenantId: string }): Promise<boolean> {
    return this.present;
  }
}
