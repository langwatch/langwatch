import { Link } from "@langwatch/browser-host/link";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Button, Grid, HStack, Spacer, Text } from "@langwatch/design-system/primitives";
import { resolveErrorCopy } from "@langwatch/error-views";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { LANGWATCH_PII_MODEL_ID } from "@langwatch/model-provider-contract";
import { useState } from "react";

import AiGatewayLayout from "../../../../ui/sections/gateway-layout.tsx";
import { useModelsApiAvailability } from "../../behavior/use-models-api-enabled.ts";
import {
  type PlaygroundAvailability,
  usePlaygroundAvailability,
  usePlaygroundBalance,
  usePlaygroundRun,
} from "../../behavior/use-models-playground.ts";
import {
  addCreditsAddress,
  playgroundModeFor,
  playgroundModels,
  playgroundRefusalOf,
} from "../../model/playground-run.ts";
import { usdText } from "../../model/usage-figures.ts";
import {
  ModelsPlaygroundAnswer,
  type PlaygroundOutcome,
} from "../blocks/models-playground-answer.tsx";
import { ModelsPlaygroundForm, type PlaygroundDraft } from "../blocks/models-playground-form.tsx";
import { ModelsQuickstart } from "../blocks/models-quickstart.tsx";

const DATA_PRIVACY_PATH = "/settings/data-privacy";

function BalanceTag() {
  const balance = usePlaygroundBalance();
  if (!balance.enabled || !balance.query.data?.available) return null;
  return (
    <HStack gap={3}>
      <Text fontSize="sm" color="fg.muted" data-testid="playground-balance">
        Credits {usdText({ usd: balance.query.data.balanceUsd })}
      </Text>
      {balance.query.data.balanceUsd === 0 && (
        <Button asChild size="xs" colorPalette="orange">
          <Link href={addCreditsAddress()}>Add credits</Link>
        </Button>
      )}
    </HStack>
  );
}

function PlaygroundHeader() {
  return (
    <PageLayout.Header>
      <PageLayout.Heading>Playground</PageLayout.Heading>
      <Spacer />
      <BalanceTag />
    </PageLayout.Header>
  );
}

/** Try a LangWatch model without code: each run is a model call paid from credits (ADR-275). */
export default function LangWatchModelsPlaygroundScreen() {
  const availability = usePlaygroundAvailability();
  return (
    <AiGatewayLayout pageTitle="Playground">
      <>
        <PlaygroundHeader />
        <PageLayout.Container>
          <PlaygroundBody availability={availability} />
        </PageLayout.Container>
      </>
    </AiGatewayLayout>
  );
}

function PlaygroundBody({ availability }: { availability: PlaygroundAvailability }) {
  const quickstart = useModelsApiAvailability();
  switch (availability.state) {
    case "loading":
      return null;
    case "not-on-cloud":
      return <ModelsQuickstart availability={quickstart} />;
    case "not-enabled":
      return (
        <Text color="fg.muted" data-testid="playground-not-enabled">
          The Playground opens once LangWatch models and prepaid credits are on for this
          organisation.
        </Text>
      );
    case "no-project":
      return <Text color="fg.muted">Pick a project first: runs show in its usage.</Text>;
    case "available":
      return <PlaygroundRunner projectId={availability.projectId} mayRun={availability.mayRun} />;
  }
}

function PlaygroundRunner({ projectId, mayRun }: { projectId: string; mayRun: boolean }) {
  const models = playgroundModels();
  const first = models.find((model) => model.id === LANGWATCH_PII_MODEL_ID) ?? models[0]!;
  const [draft, setDraft] = useState<PlaygroundDraft>({
    model: first,
    mode: playgroundModeFor({ model: first.id, wanted: "pii" }),
    text: "",
    question: "",
    criteria: "",
  });
  const run = usePlaygroundRun();
  const summary = usePlaygroundBalance().query.data;

  const outcome = outcomeOf({
    run,
    everBought: summary ? summary.purchases.length > 0 : void 0,
    balanceUsd: summary?.balanceUsd,
  });
  const onModelChange = (modelId: string) => {
    if (run.isRunning) return;
    const model = models.find((candidate) => candidate.id === modelId) ?? first;
    setDraft({ ...draft, model, mode: playgroundModeFor({ model: model.id, wanted: draft.mode }) });
    run.reset();
  };
  const onRun = () => {
    run.run({
      projectId,
      model: draft.model.id,
      mode: draft.mode,
      text: draft.text,
      ...(draft.mode === "decision" ? { question: draft.question } : {}),
      ...(draft.mode === "judge" ? { criteria: draft.criteria } : {}),
    });
  };

  return (
    <Grid templateColumns={{ base: "1fr", lg: "1fr 1fr" }} gap={4} alignItems="start">
      <ModelsPlaygroundForm
        draft={draft}
        onChange={(next) => {
          if (run.isRunning) return;
          setDraft({ ...draft, ...next });
          run.reset();
        }}
        onModelChange={onModelChange}
        onRun={onRun}
        isRunning={run.isRunning}
        mayRun={mayRun}
      />
      <ModelsPlaygroundAnswer
        outcome={outcome}
        addCreditsHref={addCreditsAddress()}
        dataPrivacyHref={DATA_PRIVACY_PATH}
      />
    </Grid>
  );
}

function outcomeOf({
  run,
  everBought,
  balanceUsd,
}: {
  run: ReturnType<typeof usePlaygroundRun>;
  everBought: boolean | undefined;
  balanceUsd: number | undefined;
}): PlaygroundOutcome {
  if (run.isRunning) return { state: "running" };
  if (run.error) {
    const copy = resolveErrorCopy({ error: run.error, fallbackTitle: "The run did not finish" });
    const handled = readHandledError(run.error);
    const costUsd = handled?.meta.costUsd;
    return {
      state: "refused",
      refusal: playgroundRefusalOf({ code: handled?.code, everBought, balanceUsd }),
      copy: {
        title: copy.title,
        description: copy.description,
        tips: copy.tips,
        ...(copy.docsUrl ? { docsUrl: copy.docsUrl } : {}),
        ...(copy.traceId ? { traceId: copy.traceId } : {}),
      },
      ...(typeof costUsd === "number" ? { costUsd } : {}),
    };
  }
  if (run.result) return { state: "answered", result: run.result };
  return { state: "empty" };
}
