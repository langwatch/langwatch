import {
  type TraceClusteringLabelWeekRow,
  type TraceClusteringSampleCounts,
  TraceClusteringSampleRepository,
  type TraceClusteringSampleRow,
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

  async countTraces(): Promise<TraceClusteringSampleCounts> {
    return { total: 0, recent: 0, assigned: 0 };
  }

  async findPageRows(): Promise<TraceClusteringSampleRow[]> {
    return [];
  }

  async countLabelsByWeek(): Promise<TraceClusteringLabelWeekRow[]> {
    return [];
  }

  async findAssignedRows(): Promise<TraceTopicAssignmentRow[]> {
    return [];
  }

  async hasTraces(): Promise<boolean> {
    return false;
  }

  async hasTopics(): Promise<boolean> {
    return false;
  }

  async hasConversations(): Promise<boolean> {
    return false;
  }
}
