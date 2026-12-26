import { redactUrlForLog } from "@langwatch/egress";

/** Some APIs answer with the next page's whole address instead of a cursor. */
export function isAddressCursor(cursor: string): boolean {
  return /^https?:\/\//i.test(cursor);
}

/** A cursor as a log line names it: an address by its origin. */
export function cursorForLog(cursor: string | null): string {
  if (cursor === null) return "first page";
  return isAddressCursor(cursor) ? redactUrlForLog(cursor) : cursor;
}
