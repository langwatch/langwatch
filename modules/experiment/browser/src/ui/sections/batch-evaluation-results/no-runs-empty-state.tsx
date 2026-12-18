/** What the results page says for an experiment that has never run, and how to start one. */
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { FlaskConical } from "lucide-react";

import type { ExperimentRow } from "../../../model/experiment-api-map.ts";

const EXPERIMENTS_DOCS = "https://docs.langwatch.ai/evaluations/experiments/overview";

export const NoRunsEmptyState = ({
  experiment,
  projectSlug,
  onNavigate,
}: {
  experiment?: ExperimentRow;
  projectSlug?: string;
  onNavigate: (href: string) => void;
}) => {
  if (experiment?.type === "EVALUATIONS_V3" && projectSlug) {
    return (
      <NoDataInfoBlock
        icon={<FlaskConical />}
        title="This experiment has no runs yet"
        description="Open it in the workbench and press Run. Each run's results show here."
        next={[
          {
            kind: "setting",
            label: "Open the experiment",
            href: `/${projectSlug}/experiments/workbench/${experiment.slug}`,
            onNavigate: ({ href }) => onNavigate(href),
          },
        ]}
        testId="experiment-no-runs"
      />
    );
  }
  return (
    <NoDataInfoBlock
      icon={<FlaskConical />}
      title="This experiment has no runs yet"
      description="Run it from your code with the LangWatch SDK. Each run's results show here as it runs."
      next={[{ kind: "docs", label: "Run an experiment from code", href: EXPERIMENTS_DOCS }]}
      testId="experiment-no-runs"
    />
  );
};
