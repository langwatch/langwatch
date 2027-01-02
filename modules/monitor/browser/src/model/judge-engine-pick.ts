/** What picking a tile or a check of How to judge makes of the judge. Pure. */
import {
  codeForVariables,
  type EngineTile,
  engineTileOf,
  isStarterCode,
  type JudgeDraft,
  type JudgeEngineKind,
  withQueryColumnFor,
} from "@langwatch/monitor-contract/draft";

import { savedTileOf } from "./online-evaluation-evaluator-picker.ts";

/** The draft with the engine picked, its body seeded from the query where it reads one. */
export function withEngine({
  judge,
  engine,
  variables,
}: {
  judge: JudgeDraft;
  engine: JudgeEngineKind;
  variables: readonly string[];
}): JudgeDraft {
  if (engine === "code" && isStarterCode(judge.code)) {
    return { ...judge, engine, code: codeForVariables({ code: judge.code, variables }) };
  }
  if (engine === "query") {
    return { ...judge, engine, query: withQueryColumnFor(judge.query, variables) };
  }
  return { ...judge, engine };
}

/**
 * The engine a tile opens on: Exact checks opens on the check last picked, else on Exact match
 * where the query selects what it compares, and on Text rules where it does not.
 */
export function engineOfTile({
  judge,
  tile,
  lastCheck,
  variables,
}: {
  judge: JudgeDraft;
  tile: EngineTile;
  /** The check picked before another tile was. */
  lastCheck: JudgeEngineKind | undefined;
  variables: readonly string[];
}): JudgeEngineKind {
  // Back on the tile of an evaluator it runs as it is.
  if (judge.saved && savedTileOf(judge.saved) === tile) return "specialised";
  if (tile !== "exact_checks") return tile;
  if (judge.engine && engineTileOf(judge.engine) === tile) return judge.engine;
  if (judge.ownCode) return judge.ownCode.check;
  if (lastCheck) return lastCheck;
  return variables.includes("expected_output") ? "exact_match" : "text_rules";
}
