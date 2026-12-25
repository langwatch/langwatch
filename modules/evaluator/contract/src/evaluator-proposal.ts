/**
 * An evaluation Langy proposes from a plain description: what a template carries, without an id
 * or a version, since nothing ships it. It only fills the editor; nothing is saved. ADR-265.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { evaluatorTemplateJudgeSchema } from "./evaluator-template.ts";

/** The longest description a proposal reads. */
export const EVALUATOR_PROPOSAL_DESCRIPTION_MAX = 2000;

const evaluatorProposalInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    description: z.string().trim().min(3).max(EVALUATOR_PROPOSAL_DESCRIPTION_MAX),
  })
  .strict();
export interface EvaluatorProposalInputSchema extends Named<
  typeof evaluatorProposalInputSchemaDefinition
> {}
export const evaluatorProposalInputSchema: EvaluatorProposalInputSchema =
  evaluatorProposalInputSchemaDefinition;
export type EvaluatorProposalInput = z.infer<typeof evaluatorProposalInputSchema>;

const evaluatorProposalSchemaDefinition = z
  .object({
    name: z.string().min(1).max(80),
    /** The one question the evaluation answers, in the reader's words. */
    question: z.string().min(1).max(300),
    level: z.enum(["trace", "conversation"]),
    /** The LangWatchQL statement the judge reads. */
    query: z.string().min(1),
    judge: evaluatorTemplateJudgeSchema,
  })
  .strict();
export interface EvaluatorProposalSchema extends Named<typeof evaluatorProposalSchemaDefinition> {}
export const evaluatorProposalSchema: EvaluatorProposalSchema = evaluatorProposalSchemaDefinition;
export type EvaluatorProposal = z.infer<typeof evaluatorProposalSchema>;
