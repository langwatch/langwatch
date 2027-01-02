/**
 * What an email about model shutdowns says, from what uses the models and what was told before.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import type { ModelShutdownEmailProps } from "@langwatch/mail";
import { modelShutdownWordsOf } from "@langwatch/model-provider-contract";
import type { ProjectIdentity } from "@langwatch/project-contract";

import {
  MODEL_USE_LIST_PATHS,
  type ModelShutdownNotice,
  type ModelUseKind,
  shutdownModelOf,
} from "./model-shutdown-mail.rules.ts";

/** Names shown per line before the rest is counted, and projects before the rest is only named. */
const NAMES_SHOWN = 5;
const PROJECTS_SHOWN = 20;

/** What the email calls something saved without a name. */
const UNNAMED = "Unnamed";

/** One named thing that uses the model, and where a person opens it. */
export type NamedModelUse = Readonly<{
  kind: ModelUseKind;
  model: string;
  name: string;
  path: string;
  /** Whether an evaluator stays on the workflow version that uses the model. */
  isPinned?: boolean;
}>;

/** What runs on a project's default model. */
export type DefaultModelUse = Readonly<{
  model: string;
  hasTopicClustering: boolean;
  evaluators: number;
}>;

export type ProjectModelUses = Readonly<{
  project: ProjectIdentity;
  named: readonly NamedModelUse[];
  defaults: readonly DefaultModelUse[];
}>;

/** What an email to one admin is about: what is due, and what this admin was told before. */
export type ModelShutdownMailDraft = Pick<ModelShutdownEmailProps, "organizationName" | "appUrl"> &
  Readonly<{ due: readonly ModelShutdownNotice[]; sent: readonly ModelShutdownNotice[] }>;

/** The due notices about models these uses name, each once and the nearest first. */
export function noticesNamedIn({
  uses,
  due,
}: {
  uses: readonly ProjectModelUses[];
  due: readonly ModelShutdownNotice[];
}): ModelShutdownNotice[] {
  const used = new Set(
    uses.flatMap(({ named, defaults }) =>
      [...named, ...defaults].map(({ model }) => shutdownModelOf(model)),
    ),
  );
  const notices = new Map(due.map((each) => [shutdownModelOf(each.model), each]));
  return [...notices]
    .filter(([model]) => used.has(model))
    .map(([model, notice]) => ({ ...notice, model }));
}

/** The uses these notices are about, without the projects that have none. */
export function usesNamedBy({
  uses,
  notices,
}: {
  uses: readonly ProjectModelUses[];
  notices: readonly ModelShutdownNotice[];
}): ProjectModelUses[] {
  const models = new Set(notices.map(({ model }) => shutdownModelOf(model)));
  const isNamed = ({ model }: { model: string }) => models.has(shutdownModelOf(model));
  return uses
    .map(({ project, named, defaults }) => ({
      project,
      named: named.filter(isNamed),
      defaults: defaults.filter(isNamed),
    }))
    .filter(({ named, defaults }) => named.length + defaults.length > 0);
}

/** Uses with the earliest shutdown first, so what a line or the email leaves out is the latest. */
function nearestFirst({
  uses,
  notices,
}: {
  uses: readonly ProjectModelUses[];
  notices: readonly ModelShutdownNotice[];
}): ProjectModelUses[] {
  const dateOf = ({ model }: { model: string }) =>
    notices.find((notice) => notice.model === shutdownModelOf(model))?.date ?? "";
  const byDate = (left: { model: string }, right: { model: string }) =>
    dateOf(left).localeCompare(dateOf(right));
  const firstOf = ({ named, defaults }: ProjectModelUses) =>
    [...named, ...defaults].map(dateOf).toSorted()[0] ?? "";
  return uses
    .map((project) => ({
      ...project,
      named: project.named.toSorted(byDate),
      defaults: project.defaults.toSorted(byDate),
    }))
    .toSorted((left, right) => firstOf(left).localeCompare(firstOf(right)));
}

export function mailPropsOf({
  draft: { organizationName, appUrl, due, sent },
  uses: unsorted,
}: {
  draft: ModelShutdownMailDraft;
  uses: readonly ProjectModelUses[];
}): ModelShutdownEmailProps {
  const notices = noticesNamedIn({ uses: unsorted, due });
  const uses = nearestFirst({ uses: unsorted, notices });
  const models = notices
    .map(({ model: id, date }) => ({ id, date, ...modelShutdownWordsOf({ modelId: id, date }) }))
    .toSorted((a, b) => a.date.localeCompare(b.date) || a.model.localeCompare(b.model));
  const nameOf = (model: string) =>
    models.find(({ id }) => id === shutdownModelOf(model))?.model ?? model;
  const isReminder = notices.every(({ model, date }) =>
    sent.some((told) => told.model === model && told.date === date),
  );
  const shown = uses.slice(0, PROJECTS_SHOWN);
  const projects = shown.map(({ project, named, defaults }) => {
    const lineOf = (kind: ModelUseKind) => {
      const own = named.filter((use) => use.kind === kind);
      const linked = own.slice(0, NAMES_SHOWN).map(({ name, model, path }: NamedModelUse) => ({
        name: name || UNNAMED,
        model: nameOf(model),
        url: `${appUrl}/${project.slug}${path}`,
      }));
      const count = own.length - linked.length;
      const url = `${appUrl}/${project.slug}${MODEL_USE_LIST_PATHS[kind]}`;
      return { shown: linked, ...(count > 0 ? { more: { count, url } } : {}) };
    };
    return {
      name: project.name || project.slug,
      defaults: defaults.map((use) => ({ ...use, model: nameOf(use.model) })),
      onlineEvaluations: lineOf("onlineEvaluations"),
      workflows: lineOf("workflows"),
      prompts: lineOf("prompts"),
      evaluators: lineOf("evaluators"),
    };
  });
  const hasDefault = uses.some(({ defaults }) => defaults.length > 0);
  return {
    organizationName,
    appUrl,
    isReminder,
    hasWorkflow: uses.some(({ named }) => named.some(({ kind }) => kind === "workflows")),
    hasPinnedWorkflow: uses.some(({ named }) => named.some(({ isPinned }) => isPinned)),
    models: models.map(({ model, provider, day }) => ({ name: model, provider, day })),
    projects,
    moreProjects: uses.slice(PROJECTS_SHOWN).map(({ project: { name, slug } }) => ({
      name: name || slug,
      url: `${appUrl}/${slug}`,
    })),
    ...(hasDefault ? { modelProvidersUrl: `${appUrl}/settings/model-providers` } : {}),
  };
}
