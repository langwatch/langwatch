/**
 * The reports of one request or span, which share one time. A report of an evaluation reported
 * before it is timed a millisecond later, so the order they were sent in still shows when an
 * earlier one is retried and accepted last (evaluation-run.feature).
 */
export function timedInReportOrder<Report extends { evaluationId: string; occurredAt: number }>({
  reports,
}: {
  reports: readonly Report[];
}): Report[] {
  const lastReportedAt = new Map<string, number>();

  return reports.map((report) => {
    const previous = lastReportedAt.get(report.evaluationId);
    const occurredAt =
      previous === undefined ? report.occurredAt : Math.max(report.occurredAt, previous + 1);
    lastReportedAt.set(report.evaluationId, occurredAt);

    return { ...report, occurredAt };
  });
}
