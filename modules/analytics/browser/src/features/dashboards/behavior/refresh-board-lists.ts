/**
 * Every way of making a board ends here, so no list is left without it.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { analyticsApi } from "../../../behavior/analytics-api.ts";

/**
 * Re-reads each list a new board shows in: its project's, the member's stars there, and the
 * organization's, which the sidebars and the library draw. Settles once those on screen have it.
 */
export async function refreshBoardLists({
  utils,
  projectId,
}: {
  utils: ReturnType<typeof analyticsApi.useUtils>;
  /** The project that keeps the board. */
  projectId: string;
}): Promise<void> {
  await Promise.all([
    utils.boards.getAll.invalidate({ projectId }),
    utils.boards.listStarred.invalidate({ projectId }),
    utils.boards.listInOrganization.invalidate(),
  ]);
}
