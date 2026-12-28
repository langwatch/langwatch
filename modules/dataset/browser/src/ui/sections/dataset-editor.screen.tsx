// Dataset editor respecting I-READY gate; dataset ID from host route (screen decides readiness).

import { useDrawer } from "@langwatch/browser-host/drawer";
import { datasetClient, DatasetHistoryDrawerToken } from "@langwatch/dataset-client";
import { HistoryIcon } from "@langwatch/design-system/history-icon";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Alert, Box, Button, Spinner, Text } from "@langwatch/design-system/primitives";
import { useAskLangy } from "@langwatch/langy-client";
import { Drama, FlaskConical } from "lucide-react";
import { useState } from "react";

import { datasetContextChip } from "../../behavior/langy/langy-context-chips.ts";
import { useRegisterLangyPageContext } from "../../behavior/langy/langy-page-context.store.ts";
import { useDatasetHost } from "../../model/dataset-host.ts";
import { scenariosFromDatasetRequest } from "../../model/scenarios-from-dataset.ts";
import { DatasetEditorTable } from "./datasets/editor/dataset-editor-table.tsx";

/**
 * The grant that offers the workbench hand-off. Read from the host, not
 * declared by the feature, because it gates a BUTTON, not the page — a
 * reader without it still opens the dataset, just isn't offered the experiment.
 */
const EXPERIMENT_PERMISSION = "evaluations:manage";

export default function DatasetEditorScreen() {
  const host = useDatasetHost();
  const project = host.project();
  const datasetId = host.route().params.id ?? "";
  const [isRetrying, setIsRetrying] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const retryNormalize = datasetClient.dataset.retryNormalize.useMutation();
  const { openDrawer } = useDrawer();
  const langy = useAskLangy();

  const datasetQuery = datasetClient.dataset.getById.useQuery(
    { projectId: project?.id ?? "", datasetId },
    {
      enabled: !!project && !!datasetId,
    },
  );

  const datasetName = datasetQuery.data?.name;
  useRegisterLangyPageContext(
    datasetId && datasetName ? [datasetContextChip({ datasetId, name: datasetName })] : [],
  );
  const status = datasetQuery.data?.status;
  // `getById` returns null for an archived or deleted dataset rather than
  // throwing: surface that explicitly rather than treating the absent row as
  // "ready" via the legacy-null branch below.
  const datasetGone = datasetQuery.isSuccess && datasetQuery.data == null;
  // Gate on `isSuccess` AND a present row: before resolving, `status` is
  // `undefined`, and `undefined == null` is `true` — which would mount the
  // editor against a still-processing dataset before status is known. Once
  // settled, a genuinely-null status (legacy rows) still reads as ready.
  const isReady =
    datasetQuery.isSuccess && datasetQuery.data != null && (status === "ready" || status == null);

  const runExperiment = () => {
    host.navigate(`/${project?.slug}/experiments/workbench?datasetId=${datasetId}`);
  };

  const handleRetry = async () => {
    if (!project) return;
    setIsRetrying(true);
    try {
      await retryNormalize.mutateAsync({ projectId: project.id, datasetId });
      await datasetQuery.refetch();
    } catch (error) {
      host.failed({ error, fallbackTitle: "Couldn't retry preparing this dataset" });
    } finally {
      setIsRetrying(false);
    }
  };

  return (
    <>
      <PageLayout.Header>
        {/* The editor owns its state, so it portals the heading, counts and buttons in here. */}
        <Box ref={setHeaderSlot} display="flex" alignItems="center" gap={3} flex={1} minWidth={0}>
          {!isReady && (
            <PageLayout.Heading truncate minWidth={0}>
              {datasetName ?? "Dataset"}
            </PageLayout.Heading>
          )}
        </Box>
      </PageLayout.Header>
      <PageLayout.Container>
        {(status === "uploading" || status === "processing") && (
          <Alert.Root status="info" marginBottom={4}>
            <Alert.Indicator>
              <Spinner size="sm" />
            </Alert.Indicator>
            <Alert.Content>
              <Alert.Title>Preparing your dataset, this can take a few minutes</Alert.Title>
            </Alert.Content>
          </Alert.Root>
        )}
        {status === "failed" && (
          <Alert.Root status="error" marginBottom={4}>
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>We could not prepare your dataset</Alert.Title>
              <Alert.Description>
                {datasetQuery.data?.statusError ??
                  "Something went wrong while processing your file. You can retry."}
              </Alert.Description>
            </Alert.Content>
            <Button
              size="sm"
              colorPalette="red"
              variant="outline"
              loading={isRetrying}
              onClick={() => void handleRetry()}
            >
              Retry
            </Button>
          </Alert.Root>
        )}
        {datasetGone && (
          <NoDataInfoBlock
            size="line"
            title="This dataset is no longer available."
            next={[
              {
                kind: "setting",
                label: "Back to datasets",
                href: `/${project?.slug}/datasets`,
                onNavigate: ({ href }) => host.navigate(href),
              },
            ]}
          />
        )}
        {isReady ? (
          <DatasetEditorTable
            datasetId={datasetId}
            readEnabled={isReady}
            floatingSelectionBar
            reviewTools
            headerSlot={headerSlot}
            headerActions={
              <>
                <PageLayout.HeaderButton
                  data-testid="open-dataset-history"
                  onClick={() => openDrawer(DatasetHistoryDrawerToken, { datasetId })}
                >
                  <HistoryIcon size={16} /> History
                </PageLayout.HeaderButton>
                {langy.canAsk && (
                  <PageLayout.HeaderButton
                    data-testid="create-scenarios-from-dataset"
                    onClick={() =>
                      langy.ask(scenariosFromDatasetRequest({ datasetId, name: datasetName }))
                    }
                  >
                    <Drama size={16} /> Create scenarios
                  </PageLayout.HeaderButton>
                )}
                {host.hasPermission(EXPERIMENT_PERMISSION) && (
                  <PageLayout.HeaderButton
                    primary
                    data-testid="run-experiment-from-dataset"
                    onClick={runExperiment}
                  >
                    <FlaskConical size={16} /> Run experiment
                  </PageLayout.HeaderButton>
                )}
              </>
            }
          />
        ) : (
          status !== "failed" &&
          !datasetGone && (
            <Text color="fg.muted">Your dataset will appear here once it is ready.</Text>
          )
        )}
      </PageLayout.Container>
    </>
  );
}
