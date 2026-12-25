/**
 * What a board's widgets read, handed to every card, and what stands in place of the charts where
 * that is nothing for this reader (ADR-004).
 */

import type { DashboardScope } from "@langwatch/dashboard-contract";
import { Spinner, Text } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import {
  BoardDataFromContext,
  type BoardSource,
  BoardSourceContext,
  KnownProjectsContext,
} from "../../../dashboard-widget/behavior/use-dashboard-widget-executor.ts";
import type { DataFromReading } from "../../model/board-data-from.ts";
import { BoardDataAggregate } from "./board-data-aggregate.tsx";
import { BoardDataUnloaded } from "./board-data-unloaded.tsx";
import { BoardDataUnreadable } from "./board-data-unreadable.tsx";

/**
 * Why the board's saved Data from leaves charts out for this reader: in place of them all, or with
 * `isPartial` above those that name their own projects.
 */
export function DataFromStatus({
  reading,
  isPartial,
  isDuplicating,
  onDuplicate,
  onRetry,
}: {
  reading: DataFromReading | undefined;
  isPartial: boolean;
  isDuplicating: boolean;
  onDuplicate: () => void;
  onRetry: () => void;
}) {
  const left = isPartial ? "some of these widgets have" : "this dashboard has";
  switch (reading?.kind) {
    case "waiting":
      return <Spinner size="sm" />;
    case "failed":
      return <BoardDataUnloaded isPartial={isPartial} onRetry={onRetry} />;
    case "unreadable":
      return (
        <BoardDataUnreadable
          isPartial={isPartial}
          isDuplicating={isDuplicating}
          onDuplicate={onDuplicate}
        />
      );
    case "aggregate":
      return <BoardDataAggregate name={reading.name} />;
    case "no-coding-agents":
      return (
        <Text textStyle="bodySm" color="fg.muted">
          {`You have no coding agents in this organization yet, so ${left} nothing to show.`}
        </Text>
      );
    case "no-readable-data":
      return (
        <Text textStyle="bodySm" color="fg.muted">
          {`You have no data you can read in this organization yet, so ${left} nothing to show.`}
        </Text>
      );
    default:
      return null;
  }
}

/**
 * What the board's widgets read where they name no project, how the reader stands to it, and the
 * projects named at once.
 */
export function BoardReads({
  source,
  known,
  children,
}: {
  source: BoardSource;
  known: readonly { id: string; name: string }[];
  children: ReactNode;
}) {
  const { reading } = source;
  return (
    <BoardSourceContext.Provider value={source}>
      <BoardDataFromContext.Provider value={reading?.kind === "reads" ? reading.reads : void 0}>
        <KnownProjectsContext.Provider value={known}>{children}</KnownProjectsContext.Provider>
      </BoardDataFromContext.Provider>
    </BoardSourceContext.Provider>
  );
}

/** Who the share warning names: the organization, or the project a Project board is shared in. */
export function shareAudience({
  to,
  names,
}: {
  to: DashboardScope | undefined;
  names: { project: string; organization: string };
}): string | undefined {
  if (to === void 0) return void 0;
  return to === "ORGANIZATION" ? names.organization : names.project;
}
