/** The models a scenario uses in place of the project's own; empty when it overrides none. */
export const scenarioModelsOf = ({
  simulatorModel,
  judgeModel,
}: {
  simulatorModel: string | null;
  judgeModel: string | null;
}): string[] => [simulatorModel, judgeModel].filter((model) => model !== null);
