/**
 * `/:project/online-evaluations/:monitorId`: one online evaluation's details page, opened on its
 * Results tab over the window the viewer picks. Behind release_online_evaluations_editor.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { BackLink } from "@langwatch/design-system/back-link";
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Badge, HStack, Skeleton, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { Switch } from "@langwatch/design-system/switch";
import { Activity, SearchX } from "lucide-react";
import type { ReactNode } from "react";
import { LuPencil } from "react-icons/lu";

import {
  refusalOf,
  useLegacyWorkbenchSlug,
  useOnlineEvaluationResults,
} from "../../behavior/use-online-evaluation-results.ts";
import { useToggleMonitor } from "../../behavior/use-toggle-monitor.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import {
  engineBadgeOf,
  isResultWindowValue,
  levelNameOf,
  RESULT_WINDOWS,
} from "../../model/online-evaluation-results-words.ts";
import { OnlineEvaluationResultsBody } from "../blocks/online-evaluation-results.tsx";
import { FullWidthListPageContent } from "../elements/full-width-list-page-content.tsx";
import { EngineChip } from "../elements/result-words.tsx";

function Refused({
  title,
  description,
  icon,
  listHref,
}: {
  title: string;
  description: string;
  icon: ReactNode;
  listHref: string;
}) {
  const host = useMonitorHost();
  return (
    <>
      <PageLayout.Header>
        <BackLink href={listHref} onNavigate={(to) => host.navigate(to)}>
          Online evaluations
        </BackLink>
      </PageLayout.Header>
      <NoDataInfoBlock title={title} description={description} icon={icon} />
    </>
  );
}

/** A legacy experiment-backed evaluation is edited in its workbench, any other in the drawer. */
function editMonitor({
  host,
  projectSlug,
  workbenchSlug,
  monitorId,
}: {
  host: ReturnType<typeof useMonitorHost>;
  projectSlug: string;
  workbenchSlug: string | undefined;
  monitorId: string;
}): void {
  if (workbenchSlug) {
    host.navigate(`/${projectSlug}/experiments/workbench/${workbenchSlug}`);
    return;
  }
  host.openOverlay({ drawer: "onlineEvaluation", params: { monitorId } });
}

export default function OnlineEvaluationDetailsScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const monitorId = host.route().params.monitorId;
  const editor = host.isEditorEnabled();
  const canManage = host.hasPermission("evaluations:manage");
  const canViewCost = host.hasPermission("cost:view");
  const timeZone = host.timeZone();

  const { monitor, results, window, pickWindow } = useOnlineEvaluationResults({
    projectId,
    monitorId,
    timeZone,
    enabled: editor === true,
  });

  const toggle = useToggleMonitor({
    projectId,
    onError: (error) => host.failed({ error, fallbackTitle: "Couldn't change the status" }),
  });
  const workbenchSlug = useLegacyWorkbenchSlug({
    projectId,
    experimentId: monitor.data?.experimentId,
    enabled: canManage && host.hasPermission("experiments:view"),
  });

  if (!projectId || !projectSlug || !monitorId) return null;
  const listHref = `/${projectSlug}/online-evaluations`;

  if (editor === false || refusalOf(results.error) === "not_enabled") {
    return (
      <Refused
        title="Results are not on for this project"
        description="The results of an online evaluation show here once the new online evaluations editor is on for this project."
        icon={<Activity size={24} />}
        listHref={listHref}
      />
    );
  }
  if (refusalOf(monitor.error) === "not_found" || refusalOf(results.error) === "not_found") {
    return (
      <Refused
        title="Online evaluation not found"
        description="This project has no online evaluation at this address. It may have been deleted."
        icon={<SearchX size={24} />}
        listHref={listHref}
      />
    );
  }

  const data = monitor.data;
  const engine = data
    ? engineBadgeOf({ checkType: data.checkType, evaluator: data.evaluator })
    : null;

  return (
    <>
      <PageLayout.Header
        actions={
          canManage && data ? (
            <PageLayout.HeaderButton
              data-testid="monitor-details-edit"
              onClick={() => editMonitor({ host, projectSlug, workbenchSlug, monitorId: data.id })}
            >
              <LuPencil size={14} />
              Edit
            </PageLayout.HeaderButton>
          ) : undefined
        }
      >
        <BackLink href={listHref} onNavigate={(to) => host.navigate(to)}>
          Online evaluations
        </BackLink>
        {data && <PageLayout.Heading>{data.name}</PageLayout.Heading>}
        {!data && !monitor.isError && <Skeleton height="20px" width="200px" />}
      </PageLayout.Header>

      <FullWidthListPageContent>
        <VStack align="stretch" gap={5} paddingBottom={8}>
          {!data && monitor.isError && (
            <Banner
              status="error"
              placement="inline"
              title="Couldn't load this online evaluation"
              action={<BannerAction onClick={() => void monitor.refetch()}>Try again</BannerAction>}
              data-testid="monitor-details-error"
            />
          )}
          {data && (
            <HStack gap={2} flexWrap="wrap" data-testid="monitor-details-facts">
              <EngineChip engine={engine} />
              <Badge colorPalette="gray" variant="subtle">
                {levelNameOf(data.level)}
              </Badge>
              <Badge colorPalette={data.enabled ? "green" : "gray"} variant="subtle">
                {data.enabled ? "Active" : "Paused"}
              </Badge>
              <Switch
                size="sm"
                colorPalette="green"
                checked={data.enabled}
                disabled={!canManage}
                inputProps={{ "aria-label": `${data.enabled ? "Pause" : "Resume"} ${data.name}` }}
                onCheckedChange={({ checked }) =>
                  toggle.setEnabled({ id: data.id, enabled: checked })
                }
              />
            </HStack>
          )}

          <HStack gap={3} flexWrap="wrap">
            <Text textStyle="lg" fontWeight="semibold">
              Results
            </Text>
            <Spacer />
            <SegmentedControl
              size="sm"
              value={window}
              aria-label="Window"
              items={RESULT_WINDOWS.map((one) => ({ value: one.value, label: one.label }))}
              onValueChange={({ value }) => {
                if (value && isResultWindowValue(value)) pickWindow(value);
              }}
            />
          </HStack>

          {(results.isLoading || editor === undefined) && (
            <Skeleton height="320px" data-testid="results-loading" />
          )}
          {results.isError && !refusalOf(results.error) && (
            <Banner
              status="error"
              placement="inline"
              title="Couldn't load the results of this online evaluation"
              action={<BannerAction onClick={() => void results.refetch()}>Try again</BannerAction>}
              data-testid="results-error"
            />
          )}
          {results.data && (
            <OnlineEvaluationResultsBody
              results={results.data}
              canViewCost={canViewCost}
              timeZone={timeZone}
            />
          )}
        </VStack>
      </FullWidthListPageContent>
    </>
  );
}
