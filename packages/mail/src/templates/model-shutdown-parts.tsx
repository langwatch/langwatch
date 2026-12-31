import type { ReactNode } from "react";
import { z } from "zod";

import { InlineLink, Paragraph } from "./email-layout.tsx";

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
export type NamedUseList = z.infer<typeof namedUses>;

const defaultUse = z.object({
  model: z.string().min(1),
  hasTopicClustering: z.boolean(),
  /** Evaluators without a model of their own that were used lately. */
  evaluators: z.number().int().nonnegative(),
});
type DefaultUse = z.infer<typeof defaultUse>;

/** What in one project uses the models. */
export const shutdownProject = z.object({
  name: z.string().min(1),
  defaults: z.array(defaultUse),
  onlineEvaluations: namedUses,
  workflows: namedUses,
  prompts: namedUses,
  evaluators: namedUses,
});
export type ShutdownProject = z.infer<typeof shutdownProject>;

/** "one", "one and two", "one, two and three". */
export const inWords = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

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

export const ProjectLine = ({ children }: { children: ReactNode }) => (
  <Paragraph style={{ margin: "0 0 2px" }}>{children}</Paragraph>
);

/** One project with a line for each kind of use it has. */
export const ProjectUses = ({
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
