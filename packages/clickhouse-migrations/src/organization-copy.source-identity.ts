/**
 * Why the table the target reads by remote() is not proven the source's own by the id each server
 * gives it, or undefined when they agree. A missing or zero id (an Ordinary database) is refused.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
export function sourceIdentityRefusal({
  table,
  address,
  direct,
  remote,
}: {
  table: string;
  /** The native address the target dials; never carries a password. */
  address: string;
  direct: string | undefined;
  remote: string | undefined;
}): string | undefined {
  const zero = "00000000-0000-0000-0000-000000000000";
  if (direct === undefined || direct === zero) {
    return `The source gives ${table} no id, so the copy cannot prove the target reads it at ${address}: move the source database to the Atomic engine`;
  }
  if (direct === remote) return undefined;
  if (remote === undefined) {
    return `The target finds no ${table} at ${address}, so it reaches another server than the source: check CLICKHOUSE_COPY_SOURCE_ADDRESS`;
  }
  return `The target reads ${table} at ${address} from another server than the source (id ${remote}, the source's is ${direct}): check CLICKHOUSE_COPY_SOURCE_ADDRESS`;
}
