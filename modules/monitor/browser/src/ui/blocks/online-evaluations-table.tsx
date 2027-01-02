/**
 * Configuration table: one row per evaluation/guardrail. Moved from platform/app
 * with substitutions for design-system and link components.
 */

import { ListTable } from "@langwatch/design-system/list-table";
import { Menu } from "@langwatch/design-system/menu";
import { Badge, Box, HStack, IconButton, Text, VStack } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import type { OnlineEvaluationPerformance } from "@langwatch/evaluation-contract";
import { findEvaluatorDefinitions } from "@langwatch/evaluator-contract";
import type { SavedModelNotice } from "@langwatch/model-provider-contract";
import {
  LuChartNoAxesCombined,
  LuCopy,
  LuEllipsis,
  LuPause,
  LuPencil,
  LuPlay,
  LuTrash,
} from "react-icons/lu";

import { type AutoPausedPlan, autoPausedWordsOf } from "../../model/auto-paused-words.ts";
import type { MissingKeyWords } from "../../model/missing-key-words.ts";
import type { PiiStatus } from "../../model/online-evaluation-results-words.ts";
import { PII_GUARDRAIL_OFF } from "../../model/pii-price-words.ts";
import { MissingKeyNotice } from "../elements/missing-key-notice.tsx";
import { ModelNotice } from "../elements/model-notice.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { PerformancePreview } from "../elements/online-evaluation-performance-preview.tsx";
import { PiiRowStatus } from "../elements/pii-row-status.tsx";

export type OnlineEvaluationRow = {
  id: string;
  name: string;
  checkType: string;
  enabled: boolean;
  /** Why the monitor paused itself, while it stays paused. */
  autoPausedReason?: string | null;
  autoPausedCause?: string | null;
  executionMode: string;
  /** What to say beside the status of PII detection; absent for any other engine. */
  piiStatus?: PiiStatus;
  /** Who created the monitor; null for monitors created before creators were recorded. */
  createdByName?: string | null;
  /** What to say when its model shut down, or shuts down within 30 days. */
  modelNotice?: SavedModelNotice | undefined;
  /** What to say when it is off and needs a key nobody set up. */
  missingKey?: MissingKeyWords | undefined;
  performance?: OnlineEvaluationPerformance;
  hasPerformanceError?: boolean;
};

export type OnlineEvaluationsTableProps = {
  projectSlug: string;
  rows: readonly OnlineEvaluationRow[];
  canManage: boolean;
  canViewAnalytics: boolean;
  /** The organization's plan, which words a pause stored with the free words. */
  plan: AutoPausedPlan;
  onEdit: (monitorId: string) => void;
  onReplicate: (monitorId: string) => void;
  onToggle: (monitorId: string) => void;
  onConfirmPrice: () => void;
  onDelete: (monitorId: string) => void;
};

/** A paused row's badge, with why it paused in its tooltip. */
function AutoPausedBadge({
  reason,
  cause,
  plan,
}: {
  reason: string;
  cause: string | null | undefined;
  plan: AutoPausedPlan;
}) {
  const words = autoPausedWordsOf({ reason, cause, plan });
  return (
    <Tooltip content={`${words.badge}: ${words.reason}`} showArrow>
      <Badge colorPalette="orange" variant="subtle" data-testid="monitor-auto-paused">
        {words.badge}
      </Badge>
    </Tooltip>
  );
}

/** Active or paused; hovering a PII guardrail that is off says what that means. */
function PlainStatus({ row }: { row: OnlineEvaluationRow }) {
  return (
    <Tooltip content={PII_GUARDRAIL_OFF} disabled={row.piiStatus !== "off_guardrail"} showArrow>
      <HStack gap={2}>
        <Box
          width="6px"
          height="6px"
          borderRadius="full"
          background={row.enabled ? "green.solid" : "fg.subtle"}
        />
        <Text textStyle="sm">{row.enabled ? "Active" : "Paused"}</Text>
      </HStack>
    </Tooltip>
  );
}

export const analyticsHref = (projectSlug: string, monitorId: string) =>
  `/${projectSlug}/analytics/evaluations?evaluationId=${encodeURIComponent(monitorId)}`;

/** The evaluation's name, what it checks with, and its model's shutdown when that is near. */
function NameAndModel({ row }: { row: OnlineEvaluationRow }) {
  const [definition] = findEvaluatorDefinitions(row.checkType);

  return (
    <VStack align="start" gap={0.5}>
      <Text fontWeight="medium">{row.name}</Text>
      <Text textStyle="xs" color="fg.muted">
        {[definition?.name ?? row.checkType, row.createdByName && `Created by ${row.createdByName}`]
          .filter(Boolean)
          .join(" • ")}
      </Text>
      <ModelNotice notice={row.modelNotice} />
      <MissingKeyNotice words={row.missingKey} />
    </VStack>
  );
}

export const OnlineEvaluationsTable = ({
  projectSlug,
  rows,
  canManage,
  canViewAnalytics,
  plan,
  onEdit,
  onReplicate,
  onToggle,
  onConfirmPrice,
  onDelete,
}: OnlineEvaluationsTableProps) => (
  <ListTable>
    <ListTable.Header>
      <ListTable.Row>
        <ListTable.ColumnHeader width="32%">Online evaluation</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="15%">Mode</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="13%">Status</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="35%">Performance, last 7 days</ListTable.ColumnHeader>
        <ListTable.ColumnHeader width="5%" label="Actions" />
      </ListTable.Row>
    </ListTable.Header>
    <ListTable.Body>
      {rows.map((row) => {
        const href = analyticsHref(projectSlug, row.id);

        return (
          <ListTable.Row key={row.id} data-testid={`monitor-row-${row.id}`}>
            <ListTable.Cell>
              <NameAndModel row={row} />
            </ListTable.Cell>
            <ListTable.Cell>
              <Badge
                colorPalette={row.executionMode === "AS_GUARDRAIL" ? "blue" : "teal"}
                variant="subtle"
              >
                {row.executionMode === "AS_GUARDRAIL" ? "Guardrail" : "Online evaluation"}
              </Badge>
            </ListTable.Cell>
            <ListTable.Cell>
              {row.autoPausedReason ? (
                <AutoPausedBadge
                  reason={row.autoPausedReason}
                  cause={row.autoPausedCause}
                  plan={plan}
                />
              ) : (
                <PlainStatus row={row} />
              )}
              <PiiRowStatus row={row} canManage={canManage} onConfirmPrice={onConfirmPrice} />
            </ListTable.Cell>
            <ListTable.Cell>
              {canViewAnalytics ? (
                <MonitorLink
                  href={href}
                  aria-label={`View analytics for ${row.name}`}
                  style={{
                    color: "inherit",
                    display: "inline-flex",
                    maxWidth: "330px",
                    textDecoration: "none",
                    width: "100%",
                  }}
                >
                  <Box
                    width="full"
                    borderRadius="md"
                    paddingY={1}
                    paddingX={2}
                    marginX={-2}
                    _hover={{ background: "bg.muted" }}
                  >
                    <PerformancePreview row={row} />
                  </Box>
                </MonitorLink>
              ) : (
                <Text textStyle="sm" color="fg.muted">
                  Analytics access required
                </Text>
              )}
            </ListTable.Cell>
            <ListTable.Cell>
              {(canViewAnalytics || canManage) && (
                <Menu.Root>
                  <Menu.Trigger asChild>
                    <IconButton aria-label={`Actions for ${row.name}`} variant="ghost" size="sm">
                      <LuEllipsis />
                    </IconButton>
                  </Menu.Trigger>
                  <Menu.Content>
                    {canViewAnalytics && (
                      <Menu.Item value="analytics" asChild>
                        <MonitorLink href={href}>
                          <LuChartNoAxesCombined />
                          View analytics
                        </MonitorLink>
                      </Menu.Item>
                    )}
                    {canManage && (
                      <>
                        <Menu.Item
                          value="edit"
                          data-testid="monitor-action-edit"
                          onClick={() => onEdit(row.id)}
                        >
                          <LuPencil />
                          Edit
                        </Menu.Item>
                        <Menu.Item value="replicate" onClick={() => onReplicate(row.id)}>
                          <LuCopy />
                          Replicate to another project
                        </Menu.Item>
                        <Menu.Item
                          value="toggle"
                          data-testid="monitor-action-toggle"
                          onClick={() => onToggle(row.id)}
                        >
                          {row.enabled ? <LuPause /> : <LuPlay />}
                          {row.enabled ? "Disable" : "Enable"}
                        </Menu.Item>
                        <Menu.Item
                          value="delete"
                          color="red.fg"
                          data-testid="monitor-action-delete"
                          onClick={() => onDelete(row.id)}
                        >
                          <LuTrash />
                          Delete
                        </Menu.Item>
                      </>
                    )}
                  </Menu.Content>
                </Menu.Root>
              )}
            </ListTable.Cell>
          </ListTable.Row>
        );
      })}
    </ListTable.Body>
  </ListTable>
);
