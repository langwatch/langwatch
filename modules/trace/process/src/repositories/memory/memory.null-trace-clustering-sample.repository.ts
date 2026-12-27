import {
  type TraceClusteringLabelWeekRow,
  TraceClusteringSampleRepository,
  type TraceTopicAssignmentRow,
} from "../../features/topic/repositories/trace-clustering-sample.repository.ts";

/** The memory tier folds no summary projection, so clustering finds nothing to read. */
export class MemoryNullTraceClusteringSampleRepository extends TraceClusteringSampleRepository {
  private constructor() {
    super();
  }

  static create(): MemoryNullTraceClusteringSampleRepository {
    return new MemoryNullTraceClusteringSampleRepository();
  }

  async countLabelsByWeek(): Promise<TraceClusteringLabelWeekRow[]> {
    return [];
  }

  async findAssignedRows(): Promise<TraceTopicAssignmentRow[]> {
    return [];
  }

  async hasConversations(): Promise<boolean> {
    return false;
  }
}
