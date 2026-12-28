/** The side of the copy that is dialled by remote(), and the variable naming its address. */
export interface CopyDialledSide {
  readonly dialled: "source" | "target";
  readonly variable: string;
}

/**
 * Why the ids each connection gives a table do not prove it is the dialled server's own, or
 * undefined when they agree. A missing or zero id (an Ordinary database) is refused.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
export function sourceIdentityRefusal({
  table,
  address,
  direct,
  remote,
  side: { dialled, variable },
}: {
  table: string;
  /** The native address that is dialled; never carries a password. */
  address: string;
  direct: string | undefined;
  remote: string | undefined;
  side: CopyDialledSide;
}): string | undefined {
  const dialler = dialled === "source" ? "target" : "source";
  const zero = "00000000-0000-0000-0000-000000000000";
  if (direct === undefined || direct === zero) {
    return `The ${dialled} gives ${table} no id, so the copy cannot prove the ${dialler} reads it at ${address}: move the ${dialled} database to the Atomic engine`;
  }
  if (direct === remote) return undefined;
  if (remote === undefined) {
    return `The ${dialler} finds no ${table} at ${address}, so it reaches another server than the ${dialled}: check ${variable}`;
  }
  return `The ${dialler} reads ${table} at ${address} from another server than the ${dialled} (id ${remote}, the ${dialled}'s is ${direct}): check ${variable}`;
}
