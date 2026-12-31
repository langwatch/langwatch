import { z } from "zod";

import { ActionRow, EmailLayout, FinePrint, InlineLink, Paragraph } from "./email-layout.tsx";
import {
  inWords,
  type NamedUseList,
  ProjectLine,
  ProjectUses,
  type ShutdownProject,
  shutdownProject,
} from "./model-shutdown-parts.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

export const modelShutdownEmailProps = z.object({
  organizationName: z.string().min(1),
  /** The models that shut down, the nearest first, each with the provider that runs it. */
  models: z
    .array(
      z.object({
        name: z.string().min(1),
        provider: z.string().min(1),
        /** In words, such as "14 January 2027". */
        day: z.string().min(1),
      }),
    )
    .min(1),
  isReminder: z.boolean(),
  /** Whether any project uses a model in a published workflow, one of `moreProjects` included. */
  hasWorkflow: z.boolean(),
  /** Whether an evaluator stays on a version of one of them that uses a model. */
  hasPinnedWorkflow: z.boolean().optional(),
  projects: z.array(shutdownProject).min(1),
  /** Projects the email only names. */
  moreProjects: z.array(z.object({ name: z.string().min(1), url: z.url() })),
  modelProvidersUrl: z
    .url()
    .optional()
    .describe("Where the default model is set; given when one is listed."),
  appUrl: z.url(),
});

export type ModelShutdownEmailProps = z.infer<typeof modelShutdownEmailProps>;

const NUMBER_WORDS = "zero one two three four five six seven eight nine ten".split(" ");
const countInWords = (count: number): string => NUMBER_WORDS[count] ?? String(count);

type StoppingModel = ModelShutdownEmailProps["models"][number];

/** The names of the models that shut down on each day, in the order the days are given. */
const namesByDay = (models: readonly StoppingModel[]): (readonly [string, readonly string[]])[] =>
  [...new Set(models.map(({ day }) => day))].map((day) => [
    day,
    models.filter((model) => model.day === day).map(({ name }) => name),
  ]);

/**
 * Names the provider when all the models are its own; otherwise the models are only counted. With
 * several days it says from which one.
 */
const headingOf = (models: readonly StoppingModel[]): string => {
  const [provider, ...others] = new Set(models.map((model) => model.provider));
  const [first, ...laterDays] = new Set(models.map(({ day }) => day));
  const when = `${laterDays.length > 0 ? "from" : "on"} ${first}`;
  const count = countInWords(models.length);
  if (others.length > 0) {
    return `${count.charAt(0).toUpperCase()}${count.slice(1)} models you use shut down ${when}`;
  }
  const what = models.length === 1 ? models[0]?.name : `${count} models you use`;
  return `${provider} shuts down ${what} ${when}`;
};

export const modelShutdownEmailSubject = ({
  models,
  isReminder,
}: Pick<ModelShutdownEmailProps, "models" | "isReminder">): string =>
  `${isReminder ? "Reminder: " : ""}${headingOf(models)}`;

/** What stops and when, over the list of what uses it. */
const Intro = ({
  organizationName,
  models,
}: {
  organizationName: string;
  models: StoppingModel[];
}) => {
  const days = namesByDay(models);
  const isOne = models.length === 1;
  const stillUse = `These parts of ${organizationName} still use ${isOne ? "it" : "them"}:`;
  if (days.length === 1) {
    return (
      <Paragraph>
        {`From that day, calls to ${isOne ? models[0]?.name : "them"} fail. ${stillUse}`}
      </Paragraph>
    );
  }
  return (
    <>
      <Paragraph style={{ margin: "0 0 2px" }}>
        Calls to these models fail from these days on:
      </Paragraph>
      {days.map(([day, names]) => (
        <ProjectLine key={day}>{`${day}: ${inWords(names)}`}</ProjectLine>
      ))}
      <Paragraph style={{ margin: "18px 0 16px" }}>{stillUse}</Paragraph>
    </>
  );
};

export const ModelShutdownEmail = ({
  organizationName,
  models,
  hasWorkflow,
  hasPinnedWorkflow,
  projects,
  moreProjects,
  modelProvidersUrl,
  appUrl,
}: ModelShutdownEmailProps) => {
  const hasSeveralModels = models.length > 1;
  const [day = "", ...laterDays] = namesByDay(models).map(([each]) => each);
  const deadline = laterDays.length > 0 ? "its model shuts down" : day.replace(/ \d{4}$/, "");
  return (
    <EmailLayout
      preview={`What in ${organizationName} still uses ${hasSeveralModels ? "them" : "it"}`}
      heading={headingOf(models)}
    >
      <Intro organizationName={organizationName} models={models} />
      {projects.map((project) => (
        <ProjectUses
          key={project.name}
          project={project}
          hasSeveralModels={hasSeveralModels}
          modelProvidersUrl={modelProvidersUrl}
        />
      ))}
      {moreProjects.length > 0 && (
        <Paragraph style={{ margin: "18px 0 2px" }}>
          {`Other projects that still use ${hasSeveralModels ? "them" : "it"}: `}
          {moreProjects.map(({ name, url }, index) => (
            <span key={url}>
              {index > 0 && ", "}
              <InlineLink href={url}>{name}</InlineLink>
            </span>
          ))}
        </Paragraph>
      )}
      <Paragraph style={{ margin: "22px 0 16px" }}>
        {`To keep them running, pick another model in each one before ${deadline}.`}
        {modelProvidersUrl && (
          <>
            {" You change the default model in Settings, under "}
            <InlineLink href={modelProvidersUrl}>Model providers</InlineLink>.
          </>
        )}
        {hasWorkflow && " Publish a workflow again after you change it."}
        {hasPinnedWorkflow &&
          " An evaluator that stays on an older version of it has to be set to the new one."}
      </Paragraph>
      <ActionRow primary={{ href: appUrl, label: "Open LangWatch" }} />
      <FinePrint>
        {`We list evaluators and prompts used in the last 30 days. Admins of ${organizationName} get this email before a model they use shuts down.`}
      </FinePrint>
    </EmailLayout>
  );
};

const APP = "https://app.langwatch.ai";
const MINI = "GPT-4.1 Mini";

const DAY = "14 January 2027";
const LARGE = "GPT-4.1";
const OPUS = "Claude Opus 4.5";

const NONE: NamedUseList = { shown: [] };

const supportAgent: ShutdownProject = {
  name: "Support agent",
  defaults: [{ model: MINI, hasTopicClustering: true, evaluators: 3 }],
  onlineEvaluations: {
    shown: [
      {
        name: "Answer relevancy",
        model: MINI,
        url: `${APP}/support-agent/online-evaluations?drawer.open=onlineEvaluation&drawer.monitorId=monitor_7Kd2ppQ4`,
      },
      {
        name: "Politeness",
        model: MINI,
        url: `${APP}/support-agent/online-evaluations/monitor_3Bn8xxL1`,
      },
    ],
  },
  workflows: {
    shown: [
      { name: "Refund check", model: MINI, url: `${APP}/support-agent/studio/workflow_9Qw4rrT2` },
    ],
  },
  prompts: NONE,
  evaluators: NONE,
};

const claimsTriage: ShutdownProject = {
  name: "Claims triage",
  defaults: [],
  onlineEvaluations: NONE,
  workflows: NONE,
  prompts: {
    shown: [
      {
        name: "claims-summary",
        model: MINI,
        url: `${APP}/claims-triage/prompts?promptId=prompt_5Hj1mmV8`,
      },
    ],
  },
  evaluators: {
    shown: [
      {
        name: "Tone",
        model: MINI,
        url: `${APP}/claims-triage/evaluators?drawer.open=evaluatorEditor&drawer.evaluatorId=evaluator_2Fc6ttY5`,
      },
    ],
  },
};

const firstMail: ModelShutdownEmailProps = {
  organizationName: "ACME",
  models: [{ name: MINI, provider: "OpenAI", day: DAY }],
  isReminder: false,
  hasWorkflow: true,
  projects: [supportAgent, claimsTriage],
  moreProjects: [],
  modelProvidersUrl: `${APP}/settings/model-providers`,
  appUrl: APP,
};

export const modelShutdownEmailTemplate = defineTemplate({
  id: "model-shutdown",
  title: "Model shuts down",
  sentWhen: "Models the organization still uses shut down within 14 days, and again in 3 days.",
  schema: modelShutdownEmailProps,
  subject: modelShutdownEmailSubject,
  Component: ModelShutdownEmail,
  fixtures: {
    "one model": firstMail,
    "the reminder": {
      ...firstMail,
      isReminder: true,
      hasWorkflow: false,
      projects: [claimsTriage],
      modelProvidersUrl: undefined,
    },
    "several models on one day": {
      ...firstMail,
      models: [
        { name: LARGE, provider: "OpenAI", day: DAY },
        { name: MINI, provider: "OpenAI", day: DAY },
      ],
      projects: [
        supportAgent,
        {
          ...claimsTriage,
          defaults: [{ model: LARGE, hasTopicClustering: false, evaluators: 1 }],
          prompts: {
            more: { count: 4, url: `${APP}/claims-triage/prompts` },
            shown: Array.from({ length: 5 }, (_, index) => ({
              name: `claims-step-${index + 1}`,
              model: LARGE,
              url: `${APP}/claims-triage/prompts?promptId=prompt_step${index + 1}`,
            })),
          },
        },
      ],
      moreProjects: [
        { name: "Invoice reader", url: `${APP}/invoice-reader` },
        { name: "Returns desk", url: `${APP}/returns-desk` },
      ],
    },
    "several models on two days": {
      ...firstMail,
      models: [
        { name: LARGE, provider: "OpenAI", day: DAY },
        { name: MINI, provider: "OpenAI", day: DAY },
        { name: OPUS, provider: "Anthropic", day: "22 January 2027" },
      ],
      projects: [
        {
          ...supportAgent,
          onlineEvaluations: {
            shown: [
              ...supportAgent.onlineEvaluations.shown,
              {
                name: "Refund tone",
                model: OPUS,
                url: `${APP}/support-agent/online-evaluations/monitor_6Tk2wwP9`,
              },
            ],
          },
        },
        {
          ...claimsTriage,
          prompts: {
            shown: [
              ...claimsTriage.prompts.shown.map((prompt) => ({ ...prompt, model: LARGE })),
              {
                name: "claims-reply",
                model: OPUS,
                url: `${APP}/claims-triage/prompts?promptId=prompt_8Ws4ggN3`,
              },
            ],
          },
        },
      ],
    },
  },
});

/** Rendered by the ops module, which sends one copy to each admin. */
export const renderModelShutdownEmail = async (
  props: ModelShutdownEmailProps,
): Promise<{ subject: string; html: string }> => {
  const { subject, html } = await renderMailTemplate(modelShutdownEmailTemplate, props);
  return { subject, html };
};
