/** How two retention periods compare; 0 keeps forever, so it is the longest. Pure. */
import { INDEFINITE_RETENTION_DAYS } from "@langwatch/data-retention-contract";

/** Whether `days` keeps rows longer than `thanDays`. */
export function keepsLonger({ days, thanDays }: { days: number; thanDays: number }): boolean {
  if (thanDays === INDEFINITE_RETENTION_DAYS) return false;
  return days === INDEFINITE_RETENTION_DAYS || days > thanDays;
}

export function longerRetentionDays(first: number, second: number): number {
  return keepsLonger({ days: first, thanDays: second }) ? first : second;
}
