/**
 * A new board that could not be made: why, and that a half-made one is gone or still there.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { toaster } from "@langwatch/design-system/toaster";

import type { AnalyticsHostApi } from "../../../model/analytics-host.ts";
import { COPY_HOLD_NOTICES, halfMadeNotice } from "../model/board-copy.ts";
import { type BoardsClient, CopyHeldError } from "./board-copy-source.ts";

/** Says why the board was not made; a personal project that can't be used has its own words. */
function reportMakingFailure({
  host,
  error,
  fallbackTitle,
}: {
  host: AnalyticsHostApi;
  error: unknown;
  fallbackTitle: string;
}): void {
  if (error instanceof CopyHeldError) {
    toaster.create({ type: "error", ...COPY_HOLD_NOTICES[error.hold] });
    return;
  }
  host.failed({ error, fallbackTitle });
}

/** Removes a half-made board, or says it is still there: not everyone may delete one. */
async function removeHalfMade({
  client,
  projectId,
  board,
}: {
  client: BoardsClient;
  projectId: string;
  board: { id: string; name: string };
}): Promise<void> {
  try {
    await client.boards.delete.mutate({ projectId, dashboardId: board.id });
  } catch {
    toaster.create({ type: "error", ...halfMadeNotice({ name: board.name }) });
  }
}

/** Gives up on making a board: says why, then removes what was made of it, if anything was. */
export async function abandonMaking({
  client,
  host,
  error,
  fallbackTitle,
  projectId,
  board,
}: {
  client: BoardsClient;
  host: AnalyticsHostApi;
  error: unknown;
  fallbackTitle: string;
  /** Where the board is kept. */
  projectId: string;
  /** The board made before the failure; undefined, none was. */
  board: { id: string; name: string } | undefined;
}): Promise<void> {
  reportMakingFailure({ host, error, fallbackTitle });
  if (board) await removeHalfMade({ client, projectId, board });
}
