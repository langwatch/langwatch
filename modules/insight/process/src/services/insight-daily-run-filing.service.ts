/**
 * Writes what a daily run found: files each new finding and renews each insight a finding
 * repeats. The ids and instants are the run's, so a run carried out twice writes the same.
 * @see modules/insight/adrs/004-daily-run.md
 */

import type { InsightEntry, InsightRunBoard, InsightSource } from "@langwatch/insight-contract";

import type { CheckedFinding } from "../rules/insight-daily-run-answer.rules.ts";
import {
  type DailyRunWindows,
  dailyRunReplay,
  decideRunFindings,
  runFindingPointer,
  runInsightId,
} from "../rules/insight-daily-run.rules.ts";
import type { InsightCommandsService } from "./insight-commands.service.ts";

type InsightDailyRunFilingMembers = Readonly<{
  commands: Pick<InsightCommandsService, "fileInsight" | "renewInsight">;
}>;

/** The run a write belongs to, the answer it is taken from, and whether it may store a card. */
type InsightRunWrite = Readonly<{
  projectId: string;
  userId: string;
  scheduleId: string;
  runId: string;
  slot: number;
  board: InsightRunBoard;
  /** The board's name as the gate read it. */
  boardName: string;
  window: DailyRunWindows["window"];
  source: InsightSource;
  /** `release_insight_actions` as the run found it before writing. */
  actionsEnabled: boolean;
}>;

export class InsightDailyRunFilingService {
  private constructor(private readonly members: InsightDailyRunFilingMembers) {}

  static create(members: InsightDailyRunFilingMembers): InsightDailyRunFilingService {
    return new InsightDailyRunFilingService(members);
  }

  /** Files or renews each finding in the answer's order, and answers how many it renewed. */
  async write({
    run,
    findings,
    insights,
    onFiled,
  }: {
    run: InsightRunWrite;
    findings: readonly CheckedFinding[];
    /** The board's insights a finding may repeat. */
    insights: readonly InsightEntry[];
    /** Told of each insight as it is filed, so those filed before a failure still count. */
    onFiled: (insightId: string) => void;
  }): Promise<number> {
    const acts = decideRunFindings({ findings, insights });
    for (const act of acts) {
      if (act.kind === "renew") await this.renew({ run, ...act });
      else onFiled(await this.file({ run, ...act }));
    }
    return acts.filter((act) => act.kind === "renew").length;
  }

  /**
   * Files a finding as a new insight. The owner, the project and the board come from the run
   * and never from the answer; the id and the instant are the run's, so a repeat files nothing new.
   * Answers the id.
   */
  private async file({
    run,
    finding,
    position,
  }: {
    run: InsightRunWrite;
    finding: CheckedFinding;
    position: number;
  }): Promise<string> {
    const { projectId, userId, scheduleId, runId, slot, actionsEnabled } = run;
    const { widget, renews: _renews, actions, draft, yLabel, xLabel, ...words } = finding;
    const insightId = runInsightId({ scheduleId, runId, position });
    await this.members.commands.fileInsight({
      tenantId: projectId,
      occurredAt: slot,
      insightId,
      ...words,
      // With the flag off the run stores no card, whatever the answer held.
      actions: actionsEnabled ? actions : [],
      draft: actionsEnabled ? draft : null,
      replay: words.lwql === null ? null : dailyRunReplay({ window: run.window, yLabel, xLabel }),
      source: run.source,
      board: runFindingPointer({ board: run.board, name: run.boardName, widget }),
      filedVia: "run",
      // A daily run is one person's schedule, so its findings are theirs (ADR-006, decision 2).
      audience: "person",
      ownerUserId: userId,
      filedByUserId: null,
      turnSource: null,
    });
    return insightId;
  }

  /**
   * Renews the insight a finding repeats: the run's words, validity, window, answer and card, on
   * the same id, stamped with the run's slot. The insight keeps its query, values and chart
   * titles; nothing here names a reader, so seen stays as it is.
   */
  private async renew({
    run,
    finding,
    insight,
  }: {
    run: InsightRunWrite;
    finding: CheckedFinding;
    insight: InsightEntry;
  }): Promise<void> {
    const { actionsEnabled, window } = run;
    await this.members.commands.renewInsight({
      tenantId: run.projectId,
      occurredAt: run.slot,
      insightId: insight.id,
      body: finding.body,
      tone: finding.tone,
      validDays: finding.validDays,
      replay:
        insight.lwql === null
          ? null
          : dailyRunReplay({
              window,
              parameters: insight.replay?.parameters ?? {},
              yLabel: insight.replay?.yLabel ?? null,
              xLabel: insight.replay?.xLabel ?? null,
            }),
      source: run.source,
      // The renewal's card is the run's: its actions, none included, replace the old ones. With
      // the flag off, null keeps the stored actions and draft, so a flag flip wipes no card.
      actions: actionsEnabled ? finding.actions : null,
      draft: actionsEnabled ? finding.draft : null,
    });
  }
}
