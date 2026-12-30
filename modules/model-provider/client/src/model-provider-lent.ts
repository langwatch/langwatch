/** Model-provider UI lent by token to screens that choose a model or connect a provider (§10.1). */

import { uiTokens } from "@langwatch/module";

/** What a screen hands model-provider's form for adding or editing one provider's credentials. */
export type EditModelProviderFormProps = {
  providerKey: string;
  /** `"new"` adds the provider; otherwise the stored provider being edited. */
  modelProviderId?: string;
  organizationId?: string | undefined;
  projectId?: string | undefined;
  /** What "the credential is saved" means to a surface that is not the settings drawer. */
  onSaved?: (saved: { chatModel?: string }) => void;
  /** Onboarding's presentation: Connect wording, model pills, no settings chrome. */
  guided?: boolean;
  /** A surface's first-model setup (Langy's panel): credentials, default chat model and Save. */
  embedded?: boolean;
  /** Why the connection did not happen: a refused credential, or a failed or timed-out sign-in. */
  onFailed?: (failure: { provider: string; code: string }) => void;
};

/** A model LangWatch serves itself, offered without a provider of the project's own. */
export type LentBuiltInModel = { value: string; label: string };

/** What a screen hands model-provider's display of one chosen model. */
export type ModelDisplayProps = {
  model: string;
  fontSize?: string;
  /** Built-in models the chosen one may be, so it reads by its label. */
  builtInModels?: readonly LentBuiltInModel[];
};

/** What a list hands model-provider to say when a row's saved models shut down. */
export type SavedModelNoticeProps = {
  /** Every model the row is saved on, or `""` for none. */
  models: readonly string[];
  /** A mark with the sentence on hover, for a row with no room for a line. */
  isMark?: boolean;
};

/** What a screen hands model-provider's model picker. */
export type ModelSelectorProps = {
  model: string;
  options: string[];
  onChange: (model: string) => void;
  size?: "sm" | "md" | "full";
  mode?: "chat" | "embedding";
  /** A "Configure available models" link at the bottom of the dropdown. */
  showConfigureAction?: boolean;
  /** Names the feature in the callout shown when no model is available. */
  forFeatureLabel?: string;
  /** Models listed first, even for a project with no provider configured. */
  builtInModels?: readonly LentBuiltInModel[];
  /** Quiet text after the chosen model's name, such as what it costs on this surface. */
  detail?: string;
  /** The chosen model's name in the body font rather than the code font. */
  nameFont?: "mono" | "body";
};

export const EditModelProviderFormToken =
  uiTokens("model-provider").component<EditModelProviderFormProps>("editModelProviderForm");
export const ModelDisplayToken =
  uiTokens("model-provider").component<ModelDisplayProps>("modelDisplay");
export const SavedModelNoticeToken =
  uiTokens("model-provider").component<SavedModelNoticeProps>("savedModelNotice");
export const ModelSelectorToken =
  uiTokens("model-provider").component<ModelSelectorProps>("modelSelector");
