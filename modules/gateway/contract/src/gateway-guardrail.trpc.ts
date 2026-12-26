/**
 * Every `gatewayGuardrails.*` procedure, declared once. Guardrails are
 * project-scoped, unlike every other gateway resource: a virtual key opts into
 * one through its own configuration.
 */

import { defineTrpcContract } from "@langwatch/module";
import { z } from "zod";

import {
  gatewayGuardrailDirectionSchema,
  gatewayGuardrailEvaluatorSchema,
  gatewayGuardrailFailureModeSchema,
  gatewayGuardrailResourceSchema,
  gatewayGuardrailVariablesSchema,
  listedGatewayGuardrailSchema,
} from "./gateway-guardrail.ts";

const projectScopeSchema = z.object({ projectId: z.string() });
const guardrailIdSchema = z.object({ projectId: z.string(), id: z.string() });

const guardrailCreateInputSchema = z.object({
  projectId: z.string(),
  name: z.string().min(1).max(128),
  description: z.string().max(512).nullable().optional(),
  evaluatorId: z.string(),
  evaluatorLabel: z.string().min(1).max(64).nullable().optional(),
  variables: gatewayGuardrailVariablesSchema.optional(),
  direction: gatewayGuardrailDirectionSchema,
  failureMode: gatewayGuardrailFailureModeSchema.optional(),
  confirmsPiiPrice: z.literal(true).optional(),
});

const guardrailUpdateInputSchema = z.object({
  projectId: z.string(),
  id: z.string(),
  name: z.string().min(1).max(128).optional(),
  description: z.string().max(512).nullable().optional(),
  evaluatorId: z.string().optional(),
  evaluatorLabel: z.string().min(1).max(64).nullable().optional(),
  variables: gatewayGuardrailVariablesSchema.optional(),
  direction: gatewayGuardrailDirectionSchema.optional(),
  failureMode: gatewayGuardrailFailureModeSchema.optional(),
  confirmsPiiPrice: z.literal(true).optional(),
  seenUpdatedAt: z.coerce.date().optional(),
});

const guardrailEvaluatorScopeSchema = z.object({
  projectId: z.string(),
  evaluatorId: z.string(),
  label: z.string().min(1).max(64).nullable(),
});

/** The archive acknowledgement, as the browser has always read it. */
const guardrailArchivedSchema = z.object({ ok: z.literal(true) }).strict();

export const gatewayGuardrailTrpc = defineTrpcContract("gatewayGuardrails")
  .query("list")
  .withInput(projectScopeSchema)
  .withOutput(listedGatewayGuardrailSchema.array())

  .query("get")
  .withInput(guardrailIdSchema)
  .withOutput(gatewayGuardrailResourceSchema.nullable())

  /** Every evaluator of the project at its latest version, with why one cannot run. */
  .query("evaluators")
  .withInput(projectScopeSchema)
  .withOutput(gatewayGuardrailEvaluatorSchema.array())

  /** One evaluator at the label a guardrail would pin. */
  .query("evaluatorAtLabel")
  .withInput(guardrailEvaluatorScopeSchema)
  .withOutput(gatewayGuardrailEvaluatorSchema)

  .mutation("create")
  .withInput(guardrailCreateInputSchema)
  .withOutput(gatewayGuardrailResourceSchema)

  .mutation("update")
  .withInput(guardrailUpdateInputSchema)
  .withOutput(gatewayGuardrailResourceSchema)

  /** Keeps a yes to the price of PII detection and changes nothing else. */
  .mutation("confirmPiiPrice")
  .withInput(guardrailIdSchema)
  .withOutput(gatewayGuardrailResourceSchema)

  .mutation("archive")
  .withInput(guardrailIdSchema)
  .withOutput(guardrailArchivedSchema)
  .build();
