import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { Box, Text, VisuallyHidden } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import type { SavedModelNoticeProps } from "@langwatch/model-provider-client";
import {
  isAtOwnAddress,
  isCustomModelOf,
  savedModelNoticeOf,
} from "@langwatch/model-provider-contract";
import { AlertTriangle, CalendarClock } from "lucide-react";

import { api } from "../../behavior/model-provider-api.ts";

/**
 * Says which of a row's saved models shut down, or do within 30 days. A custom model on any row,
 * or the selected row at the customer's own address, may keep answering, so the rows are read
 * first, and only when there is something to say.
 * @see modules/model-provider/specs/saved-model-notice.feature
 */
export function SavedModelNotice({ models, isMark = false }: SavedModelNoticeProps) {
  const { project } = useOrganizationTeamProject();
  const due = [...new Set(models)].filter((modelId) => savedModelNoticeOf({ modelId }).isDue);
  const input = { projectId: project?.id ?? "" };
  const options = { enabled: !!project?.id && due.length > 0 };
  const { data: providers } = api.modelProvider.listAllForProjectForFrontend.useQuery(
    input,
    options,
  );
  const { data: selected } = api.modelProvider.getAllForProjectForFrontend.useQuery(input, options);
  if (!providers || !selected) return null;

  const isElsewhere = (model: string) =>
    !!selected[model.split("/")[0] ?? ""]?.enabled &&
    isAtOwnAddress({ model, providers: selected });
  return due
    .filter((modelId) => !isCustomModelOf({ modelId, providers }))
    .filter((modelId) => !isElsewhere(modelId))
    .map((modelId) =>
      isMark ? (
        <NoticeMark key={modelId} modelId={modelId} />
      ) : (
        <NoticeSentence key={modelId} modelId={modelId} />
      ),
    );
}

function NoticeSentence({ modelId }: { modelId: string }) {
  const notice = savedModelNoticeOf({ modelId });
  if (!notice.isDue) return null;
  return (
    <Text
      textStyle="xs"
      color={notice.isShutDown ? "red.fg" : "orange.fg"}
      data-testid="saved-model-notice"
    >
      {notice.sentence}
    </Text>
  );
}

function NoticeMark({ modelId }: { modelId: string }) {
  const notice = savedModelNoticeOf({ modelId });
  if (!notice.isDue) return null;
  const Icon = notice.isShutDown ? AlertTriangle : CalendarClock;
  return (
    <Tooltip content={notice.sentence} positioning={{ placement: "top" }} showArrow>
      <Box
        color={notice.isShutDown ? "red.fg" : "orange.fg"}
        flexShrink={0}
        borderRadius="sm"
        tabIndex={0}
        _focusVisible={{ outline: "2px solid", outlineColor: "colorPalette.focusRing" }}
        data-testid="saved-model-notice"
      >
        <Icon size={14} aria-hidden />
        <VisuallyHidden>{notice.sentence}</VisuallyHidden>
      </Box>
    </Tooltip>
  );
}
