/** The chat model a project starts a new judge on: one its own providers can answer. Pure. */
import { expandLatestAlias, pickChatModel } from "./catalog/latest-aliases.ts";
import { allModelOptions } from "./model-options.ts";
import type { ModelProviderEditorValue } from "./model-provider-registry.ts";
import { modelSelectionFrom, type ModelOptionGroup } from "./model-selection.ts";

/** Where a project starts: a model it can call, or the need to add a provider first. */
export type DefaultChatModel =
  | Readonly<{ status: "found"; model: string }>
  | Readonly<{ status: "none" }>;

/** A provider's models, the best start first: its fast tier, its main one, then as listed. */
function startsOf({ provider, models }: ModelOptionGroup): string[] {
  const offered = models.map((model) => model.value);
  // Azure answers under the names of the project's own deployments, never the catalogue's.
  if (provider === "azure" && models[0]?.isCustom) return offered;
  const fast = pickChatModel(provider, "fast");
  const main = pickChatModel(provider, "main");
  return [
    ...offered.filter((model) => model === fast),
    ...offered.filter((model) => model === main),
    ...offered,
  ];
}

/**
 * The project's default model, an alias as the model it stands for, when a picker offers it; else
 * the start of that default's provider, then of the others. None when no provider offers a chat
 * model, so a caller asks for one instead of guessing.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
export function defaultChatModelOf({
  resolved,
  providers,
}: {
  /** What the project's default model setting resolved to, when it did. */
  resolved: string | undefined;
  providers: readonly ModelProviderEditorValue[];
}): DefaultChatModel {
  const { selectOptions, groupedByProvider } = modelSelectionFrom({
    providers,
    options: allModelOptions,
    mode: "chat",
    featureKey: undefined,
  });
  const wanted = resolved === undefined ? undefined : expandLatestAlias(resolved);
  const wantedProvider = wanted?.split("/")[0];
  const [model] = [
    ...selectOptions.map((option) => option.value).filter((value) => value === wanted),
    ...groupedByProvider.filter((group) => group.provider === wantedProvider).flatMap(startsOf),
    ...groupedByProvider.filter((group) => group.provider !== wantedProvider).flatMap(startsOf),
  ];
  return model === undefined ? { status: "none" } : { status: "found", model };
}
