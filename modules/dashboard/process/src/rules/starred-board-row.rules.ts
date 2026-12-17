import type { Board, Dashboard } from "@langwatch/dashboard-contract";

import { answeredBoard } from "./answered-board.rules.ts";

/** A board as a star list carries it: no home product, nor whether a key, or which, made it. */
export function starredBoardRow({ board }: { board: Board }): Dashboard {
  const { homeProduct: _homeProduct, madeByKey: _madeByKey, ...dashboard } = answeredBoard(board);
  return dashboard;
}
