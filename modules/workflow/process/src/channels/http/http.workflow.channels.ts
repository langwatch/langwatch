import { CloudWatchLogsClient } from "@aws-sdk/client-cloudwatch-logs";
import { LambdaClient } from "@aws-sdk/client-lambda";
import { fromTokenFile } from "@aws-sdk/credential-providers";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import type { BoundApis } from "@langwatch/process";
import { nlpInternalSecret, type ScopedSecrets } from "@langwatch/secrets";
import {
  nlpLambdaFleetFromSecret,
  type NlpLambdaFleetCredentials,
  type WorkflowServerConfig,
} from "@langwatch/workflow-contract";

import type { WorkflowNlpRuntime } from "../../app/workflow.app.ts";
import {
  buildStudioLambdaConfig,
  studioLambdaEgress,
  studioLambdaConfigFingerprint,
} from "../../rules/nlp-lambda-config.rules.ts";
import { readOrganizationNetworks } from "../../rules/nlp-lambda-placement.rules.ts";
import { AwsNlpLambdaArnResolverChannel } from "../aws.nlp-lambda-arn-resolver.channel.ts";
import { AwsNlpLambdaFleetChannel } from "../aws.nlp-lambda-fleet.channel.ts";
import { AwsNlpLambdaInvokeChannel } from "../aws.nlp-lambda-invoke.channel.ts";
import { AwsNlpLambdaStreamInvokeChannel } from "../aws.nlp-lambda-stream-invoke.channel.ts";
import {
  nlpLambdaFleetSecret,
  s3KeySaltSecret,
  type WorkflowChannels,
} from "../workflow.channels.ts";
import {
  HttpWorkflowNlpRuntimeAdapter,
  UnconfiguredWorkflowNlpRuntimeAdapter,
} from "./http.workflow-nlp-runtime.channel.ts";
import {
  HttpWorkflowStudioStreamAdapter,
  UnconfiguredWorkflowStudioStreamAdapter,
} from "./http.workflow-studio-stream.channel.ts";

const logger = createLogger("langwatch:workflows");

/** Main's retry budget, enough to ride out a cold fleet's concurrency burst. */
const NLP_LAMBDA_CLIENT_MAX_ATTEMPTS = 6;

/** A web-identity role reads the pod's projected token (`AWS_WEB_IDENTITY_TOKEN_FILE`). */
function fleetClientCredentials(credentials: NlpLambdaFleetCredentials) {
  if (credentials.kind === "web-identity") {
    return fromTokenFile({ roleArn: credentials.roleArn });
  }

  return { accessKeyId: credentials.accessKeyId, secretAccessKey: credentials.secretAccessKey };
}

/**
 * The one shared service, beside a fleet. Its credential (ADR-132) never reaches a
 * per-project function, since user code there can read its invokes.
 */
function sharedRuntimeAt({
  serviceUrl,
  secrets,
}: {
  serviceUrl: string;
  secrets: ScopedSecrets;
}): Promise<WorkflowNlpRuntime> {
  return secrets.into(nlpInternalSecret, (internalSecret) =>
    HttpWorkflowNlpRuntimeAdapter.create({ serviceUrl, internalSecret }),
  );
}

/**
 * Main's precedence: a named fleet wins, and one that cannot be used refuses by
 * name rather than falling back; with none, the engine address; with neither,
 * every run refuses by name. See modules/workflow/specs/studio-lambda-stream.feature.
 */
export class HttpWorkflowChannels {
  static readonly requires = [] as const;
  /** Bound, not peers, so gateway and evaluator may keep depending on workflow (record §5). */
  static readonly binds = { spend: GatewayApi, evaluators: EvaluatorApi } as const;

  static async create({
    config,
    secrets,
    bound,
  }: {
    config: WorkflowServerConfig;
    secrets: ScopedSecrets;
    bound: BoundApis<typeof HttpWorkflowChannels.binds>;
  }): Promise<WorkflowChannels> {
    const named = await secrets.into(nlpLambdaFleetSecret, (raw) =>
      nlpLambdaFleetFromSecret.safeParse(raw),
    );
    if (!named.success) {
      const reason =
        named.error.issues[0]?.message ?? "The NLP Lambda fleet configuration cannot be used.";
      logger.error({ reason }, "the named NLP Lambda fleet is unusable; studio runs will refuse");

      return {
        ...bound,
        engine: {
          kind: "single",
          stream: UnconfiguredWorkflowStudioStreamAdapter.create({ reason }),
          runtime: UnconfiguredWorkflowNlpRuntimeAdapter.create({ reason }),
          perProjectEngines: true,
        },
      };
    }

    const cacheKeySalt = await secrets.into(s3KeySaltSecret, (salt) => salt);
    if (named.data) {
      const fields = named.data;
      const lambdaConfig = buildStudioLambdaConfig({
        fields: {
          region: fields.AWS_REGION,
          credentials: fields.credentials,
          roleArn: fields.role_arn,
          imageUri: fields.image_uri,
          imageOrder: fields.image_order,
          cacheBucket: fields.cache_bucket,
          subnetIds: fields.subnet_ids,
          securityGroupIds: fields.security_group_ids,
        },
        langwatchEndpoint: config.publicBaseUrl ?? "",
        codeBlockTimeoutRawValue: config.nlpCodeBlockTimeoutSeconds,
        stagingThresholdBytesRawValue: config.stagingThresholdBytes,
        stagingTtlSecondsRawValue: config.stagingTtlSeconds,
        egress: studioLambdaEgress(config),
        privateEndpointsVerifyKey: config.privateEndpointsVerifyKey,
      });
      const networks = readOrganizationNetworks(fields.organization_security_group_ids);
      for (const problem of networks.problems) {
        logger.error(
          { organizationId: problem.organizationId, reason: problem.reason },
          "LANGWATCH_NLP_LAMBDA_CONFIG names an organization network that cannot be used; that organization runs on the shared network",
        );
      }
      const credentials = fleetClientCredentials(lambdaConfig.credentials);
      const lambda = new LambdaClient({
        region: lambdaConfig.region,
        credentials,
        maxAttempts: NLP_LAMBDA_CLIENT_MAX_ATTEMPTS,
      });
      // One SDK attempt: its retry re-invokes a function that may already run customer code.
      const invokeLambda = new LambdaClient({
        region: lambdaConfig.region,
        credentials,
        maxAttempts: 1,
      });
      const logs = new CloudWatchLogsClient({ region: lambdaConfig.region, credentials });

      return {
        ...bound,
        engine: {
          kind: "lambda",
          resolver: AwsNlpLambdaArnResolverChannel.create({
            lambda,
            logs,
            config: lambdaConfig,
            logger,
          }),
          streamInvoke: AwsNlpLambdaStreamInvokeChannel.create({ lambda }),
          invoke: AwsNlpLambdaInvokeChannel.create({ lambda: invokeLambda }),
          ...(config.nlpServiceUrl
            ? {
                sharedRuntime: await sharedRuntimeAt({ serviceUrl: config.nlpServiceUrl, secrets }),
              }
            : {}),
          fleet: AwsNlpLambdaFleetChannel.create({ lambda, logs, logger }),
          imageUri: lambdaConfig.imageUri,
          imageOrder: lambdaConfig.imageOrder,
          configFingerprint: studioLambdaConfigFingerprint(lambdaConfig, networks.networks),
          organizationNetworks: networks.networks,
          sharedSecurityGroupIds: lambdaConfig.securityGroupIds,
          stagingThresholdBytes: lambdaConfig.stagingThresholdBytes,
          stagingTtlSeconds: lambdaConfig.stagingTtlSeconds,
          cacheKeySalt,
          close: () => {
            lambda.destroy();
            invokeLambda.destroy();
            logs.destroy();
          },
        },
      };
    }

    const serviceUrl = config.nlpServiceUrl;
    if (!serviceUrl) {
      return {
        ...bound,
        engine: {
          kind: "single",
          stream: UnconfiguredWorkflowStudioStreamAdapter.create(),
          runtime: UnconfiguredWorkflowNlpRuntimeAdapter.create(),
          perProjectEngines: false,
        },
      };
    }

    // The single shared service's credential (ADR-132), read only here: a per-project function
    // never receives it, since user code there can read its invokes.
    const internalSecret = await secrets.into(nlpInternalSecret, (secret) => secret);

    return {
      ...bound,
      engine: {
        kind: "single",
        stream: HttpWorkflowStudioStreamAdapter.create({
          serviceUrl,
          internalSecret,
          cacheKeySalt,
        }),
        runtime: HttpWorkflowNlpRuntimeAdapter.create({ serviceUrl, internalSecret }),
        perProjectEngines: false,
      },
    };
  }
}
