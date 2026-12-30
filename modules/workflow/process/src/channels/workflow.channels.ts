import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import { Secret } from "@langwatch/secrets";

import type { WorkflowNlpRuntime } from "../app/workflow.app.ts";
import type { OrganizationNetworks } from "../rules/nlp-lambda-placement.rules.ts";
import type { AwsNlpLambdaFleetChannel } from "./aws.nlp-lambda-fleet.channel.ts";
import type {
  NlpLambdaArnResolver,
  NlpLambdaInvoke,
  NlpLambdaStreamInvoke,
  WorkflowStudioStream,
} from "./nlp-lambda.channel.ts";

/** The per-project studio fleet (`LANGWATCH_NLP_LAMBDA_CONFIG`): a credential, not config. */
export const nlpLambdaFleetSecret = Secret.load("LANGWATCH_NLP_LAMBDA_CONFIG", { optional: true });

/** Main's salt for the per-project engine cache key (`S3_KEY_SALT`); unset sends none. */
export const s3KeySaltSecret = Secret.load("S3_KEY_SALT", { optional: true });

/** An engine whose stream and runtime are already whole: one address, or none usable. */
type WorkflowSingleEngine = Readonly<{
  kind: "single";
  stream: WorkflowStudioStream;
  runtime: WorkflowNlpRuntime;
  /** A fleet is named, usable or not: main's `LANGWATCH_NLP_LAMBDA_CONFIG` presence test. */
  perProjectEngines: boolean;
}>;

/** The AWS channels of a project-function engine; the app resolves ARNs over them. */
type WorkflowLambdaEngine = Readonly<{
  kind: "lambda";
  resolver: NlpLambdaArnResolver;
  streamInvoke: NlpLambdaStreamInvoke;
  invoke: NlpLambdaInvoke;
  /** The deployment's shared engine, for LangWatch's own programs only (ADR-287). */
  sharedRuntime?: WorkflowNlpRuntime | undefined;
  fleet: AwsNlpLambdaFleetChannel;
  imageUri: string;
  /** Where this deployment's image sits in rollout order; absent where the fleet names none. */
  imageOrder?: number | undefined;
  configFingerprint: string;
  /** The networks the deployment names per organization, for private endpoint functions. */
  organizationNetworks: OrganizationNetworks;
  /** The network every function sits in. */
  sharedSecurityGroupIds: readonly string[];
  stagingThresholdBytes: number;
  stagingTtlSeconds: number;
  cacheKeySalt: string | undefined;
  /** Releases the AWS clients the channels share. */
  close(): void;
}>;

/** Where an engine run's provider usage is written: the gateway's spend ledger (ADR-193). */
export type WorkflowProviderSpend = Pick<GatewayApi, "recordProviderUsage">;

/** Asked before a publish, which changes what the evaluators following a workflow run. */
export type WorkflowEvaluators = Pick<
  EvaluatorApi,
  "assertWorkflowPublishable" | "assertWorkflowUnpublishable"
>;

/** Every channel workflow holds, as the container hands them to the module class. */
export interface WorkflowChannels {
  readonly engine: WorkflowSingleEngine | WorkflowLambdaEngine;
  readonly spend: WorkflowProviderSpend;
  readonly evaluators: WorkflowEvaluators;
}
