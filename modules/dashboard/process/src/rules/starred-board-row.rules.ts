import type { Board, Dashboard } from "@langwatch/dashboard-contract";

import { answeredBoard } from "./answered-board.rules.ts";

/** A board as a star list carries it: star lists name no home product, nor the key that made it. */
export function starredBoardRow({ board }: { board: Board }): Dashboard {
  const { homeProduct: _homeProduct, ...dashboard } = answeredBoard(board);
  return dashboard;
}
