import type { ReactNode } from "react";
import { z } from "zod";

import { ActionRow, EmailLayout, FinePrint, InlineLink, Paragraph } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

const namedUse = z.object({
  name: z.string().min(1),
  /** The model's name, as in `models`; shown only when the email is about several. */
  model: z.string().min(1),
  url: z.url(),
});
/** The names a line shows, and how many more it only counts, with the page that lists them all. */
const namedUses = z.object({
  shown: z.array(namedUse),
  more: z.object({ count: z.number().int().positive(), url: z.url() }).optional(),
});
type NamedUseList = z.infer<typeof namedUses>;

const defaultUse = z.object({
  model: z.string().min(1),
  hasTopicClustering: z.boolean(),
  /** Evaluators without a model of their own that were used lately. */
  evaluators: z.number().int().nonnegative(),
});
type DefaultUse = z.infer<typeof defaultUse>;

const shutdownProject = z.object({
  name: z.string().min(1),
  defaults: z.array(defaultUse),
  onlineEvaluations: namedUses,
  workflows: namedUses,
  prompts: namedUses,
  evaluators: namedUses,
});
type ShutdownProject = z.infer<typeof shutdownProject>;

export const modelShutdownEmailProps = z.object({
  organizationName: z.string().min(1),
  /** The day in words, such as "14 January 2027". */
  day: z.string().min(1),
  /** The models that shut down that day, each with the provider that runs it. */
  models: z.array(z.object({ name: z.string().min(1), provider: z.string().min(1) })).min(1),
  isReminder: z.boolean(),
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

const inWords = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const NUMBER_WORDS = "zero one two three four five six seven eight nine ten".split(" ");
const countInWords = (count: number): string => NUMBER_WORDS[count] ?? String(count);

/** Names the provider when all the models are its own; otherwise the models are only counted. */
const headingOf = ({ models, day }: Pick<ModelShutdownEmailProps, "models" | "day">): string => {
  const [provider, ...others] = new Set(models.map((model) => model.provider));
  const count = countInWords(models.length);
  if (others.length > 0) {
    return `${count.charAt(0).toUpperCase()}${count.slice(1)} models you use shut down on ${day}`;
  }
  const what = models.length === 1 ? models[0]?.name : `${count} models you use`;
  return `${provider} shuts down ${what} on ${day}`;
};

export const modelShutdownEmailSubject = (
  props: Pick<ModelShutdownEmailProps, "models" | "day" | "isReminder">,
): string => `${props.isReminder ? "Reminder: " : ""}${headingOf(props)}`;

/** "topic clustering and 3 evaluators without their own model use it". */
const usersOf = ({ hasTopicClustering, evaluators }: DefaultUse): string => {
  const own = evaluators === 1 ? "its" : "their";
  const counted = `${evaluators} evaluator${evaluators === 1 ? "" : "s"} without ${own} own model`;
  const users = [
    ...(hasTopicClustering ? ["topic clustering"] : []),
    ...(evaluators > 0 ? [counted] : []),
  ];
  const isPlural = users.length > 1 || evaluators > 1;
  return `${inWords(users)} ${isPlural ? "use" : "uses"} it`;
};

const NamedUses = ({
  label,
  uses,
  hasSeveralModels,
}: {
  label: string;
  uses: NamedUseList;
  hasSeveralModels: boolean;
}) => {
  if (uses.shown.length === 0) return null;
  return (
    <ProjectLine>
      {`${label}: `}
      {uses.shown.map(({ name, model, url }, index) => (
        <span key={`${model} ${url}`}>
          {index > 0 && ", "}
          <InlineLink href={url}>{name}</InlineLink>
          {hasSeveralModels && ` (${model})`}
        </span>
      ))}
      {uses.more && (
        <>
          {" and "}
          <InlineLink href={uses.more.url}>{`${uses.more.count} more`}</InlineLink>
        </>
      )}
    </ProjectLine>
  );
};

const ProjectLine = ({ children }: { children: ReactNode }) => (
  <Paragraph style={{ margin: "0 0 2px" }}>{children}</Paragraph>
);

const ProjectUses = ({
  project,
  hasSeveralModels,
  modelProvidersUrl,
}: {
  project: ShutdownProject;
  hasSeveralModels: boolean;
  modelProvidersUrl: string | undefined;
}) => (
  <>
    <Paragraph style={{ margin: "18px 0 2px", fontWeight: 600 }}>{project.name}</Paragraph>
    {project.defaults.map((use) => (
      <ProjectLine key={use.model}>
        {modelProvidersUrl ? (
          <InlineLink href={modelProvidersUrl}>Default model</InlineLink>
        ) : (
          "Default model"
        )}
        {`${hasSeveralModels ? ` ${use.model}` : ""} (${usersOf(use)})`}
      </ProjectLine>
    ))}
    <NamedUses
      label="Online evaluations"
      uses={project.onlineEvaluations}
      hasSeveralModels={hasSeveralModels}
    />
    <NamedUses
      label="Published workflows"
      uses={project.workflows}
      hasSeveralModels={hasSeveralModels}
    />
    <NamedUses label="Prompts" uses={project.prompts} hasSeveralModels={hasSeveralModels} />
    <NamedUses label="Evaluators" uses={project.evaluators} hasSeveralModels={hasSeveralModels} />
  </>
);

export const ModelShutdownEmail = ({
  organizationName,
  day,
  models,
  projects,
  moreProjects,
  modelProvidersUrl,
  appUrl,
}: ModelShutdownEmailProps) => {
  const hasSeveralModels = models.length > 1;
  const hasWorkflow = projects.some(({ workflows }) => workflows.shown.length > 0);
  return (
    <EmailLayout
      preview={`What in ${organizationName} still uses ${hasSeveralModels ? "them" : "it"}`}
      heading={headingOf({ models, day })}
    >
      <Paragraph>
        {`From that day, calls to ${hasSeveralModels ? "them" : models[0]?.name} fail. These parts of ${organizationName} still use ${hasSeveralModels ? "them" : "it"}:`}
      </Paragraph>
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
        {`To keep them running, pick another model in each one before ${day.replace(/ \d{4}$/, "")}.`}
        {modelProvidersUrl && (
          <>
            {" You change the default model in Settings, under "}
            <InlineLink href={modelProvidersUrl}>Model providers</InlineLink>.
          </>
        )}
        {hasWorkflow && " Publish a workflow again after you change it."}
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
  day: "14 January 2027",
  models: [{ name: MINI, provider: "OpenAI" }],
  isReminder: false,
  projects: [supportAgent, claimsTriage],
  moreProjects: [],
  modelProvidersUrl: `${APP}/settings/model-providers`,
  appUrl: APP,
};

export const modelShutdownEmailTemplate = defineTemplate({
  id: "model-shutdown",
  title: "Model shuts down",
  sentWhen: "A model the organization still uses shuts down in 14 days, and again in 3 days.",
  schema: modelShutdownEmailProps,
  subject: modelShutdownEmailSubject,
  Component: ModelShutdownEmail,
  fixtures: {
    "one model": firstMail,
    "the reminder": {
      ...firstMail,
      isReminder: true,
      projects: [claimsTriage],
      modelProvidersUrl: undefined,
    },
    "several models on one day": {
      ...firstMail,
      models: [
        { name: "GPT-4.1", provider: "OpenAI" },
        { name: MINI, provider: "OpenAI" },
      ],
      projects: [
        supportAgent,
        {
          ...claimsTriage,
          defaults: [{ model: "GPT-4.1", hasTopicClustering: false, evaluators: 1 }],
          prompts: {
            more: { count: 4, url: `${APP}/claims-triage/prompts` },
            shown: Array.from({ length: 5 }, (_, index) => ({
              name: `claims-step-${index + 1}`,
              model: "GPT-4.1",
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
  },
});

/** Rendered by the ops module, which sends one copy to each admin. */
export const renderModelShutdownEmail = async (
  props: ModelShutdownEmailProps,
): Promise<{ subject: string; html: string }> => {
  const { subject, html } = await renderMailTemplate(modelShutdownEmailTemplate, props);
  return { subject, html };
};
