/** The approval page of one request, on this installation's origin. */
export function staffAccessApprovalPath({ requestId }: { requestId: string }): string {
  return `/ops/agents/approve/${encodeURIComponent(requestId)}`;
}
