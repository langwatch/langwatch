/**
 * Finds, creates, or reconciles the Lambda function one project's studio
 * engine runs on, and answers with its ARN. A pod never moves a function to an
 * older release than it runs: during a rollout old and new pods serve together.
 * @see specs/nlp-go/studio-lambda-cache.feature
 */
import type { CloudWatchLogsClient } from "@aws-sdk/client-cloudwatch-logs";
import { CreateLogGroupCommand, PutRetentionPolicyCommand } from "@aws-sdk/client-cloudwatch-logs";
import {
  CreateFunctionCommand,
  DeleteFunctionConcurrencyCommand,
  GetFunctionCommand,
  GetFunctionConcurrencyCommand,
  PutFunctionConcurrencyCommand,
  TagResourceCommand,
  UpdateFunctionCodeCommand,
  UpdateFunctionConfigurationCommand,
  type LambdaClient,
  type FunctionConfiguration,
  type GetFunctionCommandOutput,
} from "@aws-sdk/client-lambda";
import type { Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import { WorkflowRunnerStartingError } from "@langwatch/workflow-contract";

import {
  LAMBDA_INVOCATION_TIMEOUT_SECONDS,
  NLP_LAMBDA_IMAGE_ORDER_TAG,
  NLP_LAMBDA_MEMORY_SIZE_MB,
  nlpLambdaFunctionName,
  buildStudioLambdaEnvironment,
  recordedImageOrder,
  studioLambdaRolloutStanding,
  withoutRemovedEnvironment,
  withoutUndesiredFence,
  type StudioLambdaConfig,
} from "../rules/nlp-lambda-config.rules.ts";
import type { NlpLambdaPlacement } from "../rules/nlp-lambda-placement.rules.ts";
import { type NlpLambdaArnResolver, type NlpLambdaResolution } from "./nlp-lambda.channel.ts";

const LOG_GROUP_ROOT = "/aws/lambda/";
const LOG_RETENTION_DAYS = 365;
const READY_POLL_ATTEMPTS = 60;
const READY_POLL_INTERVAL_MS = 500;
/** Under the 20 s an open Studio tab waits for its first event; then the run answers "starting". */
const NEW_NETWORK_READY_DEADLINE_MS = 15_000;

/** `organization`: the usual wait, ending in "still starting" so a queued caller tries again. */
type Patience = "usual" | "organization" | "new_network";

export class AwsNlpLambdaArnResolverChannel implements NlpLambdaArnResolver {
  static create(options: {
    lambda: LambdaClient;
    logs: CloudWatchLogsClient;
    config: StudioLambdaConfig;
    logger?: Pick<Logger, "info" | "warn"> | undefined;
    /** Injected so a test drives the poll loop without real time. */
    wait?: (ms: number) => Promise<void>;
    /** The clock the new-network deadline reads, in epoch milliseconds. */
    now?: () => number;
  }): AwsNlpLambdaArnResolverChannel {
    return new AwsNlpLambdaArnResolverChannel(options);
  }

  private constructor(
    private readonly options: {
      lambda: LambdaClient;
      logs: CloudWatchLogsClient;
      config: StudioLambdaConfig;
      logger?: Pick<Logger, "info" | "warn"> | undefined;
      wait?: (ms: number) => Promise<void>;
      now?: () => number;
    },
  ) {}

  async resolve(input: {
    projectId: string;
    placement?: NlpLambdaPlacement | undefined;
  }): Promise<NlpLambdaResolution> {
    const placement = input.placement ?? {
      functionName: nlpLambdaFunctionName({ projectId: input.projectId }),
      securityGroupIds: this.options.config.securityGroupIds,
    };
    const { functionName } = placement;
    const existing = await this.tryReadConfiguration(functionName);
    // Also on an existing function, so a stop a failed run did not carry lands on the next one.
    // A project outside the map has no other function to read: it pays no call here.
    if (existing) await this.carryStop({ placement, projectId: input.projectId });
    const synced = existing
      ? await this.sync({ functionName, existing, projectId: input.projectId, placement })
      : {
          current: await this.createFunction({ placement, projectId: input.projectId }),
          ...this.ownImage(),
          unprotected: false,
        };

    // A function still being created, by this run or another pod's, may need a new interface.
    const fresh = !existing || existing.State === "Pending" || synced.moved === true;
    await this.pollUntilReady(functionName, this.patienceFor({ placement, fresh }));

    const arn = synced.current.FunctionArn;
    if (!arn) {
      throw new Error(`AWS reported no ARN for the studio Lambda ${functionName}.`);
    }

    return {
      arn,
      imageUri: synced.imageUri,
      imageOrder: synced.imageOrder,
      ...(synced.unprotected ? { unprotected: true } : {}),
    };
  }

  /** Only a function just created in, or moved to, a network beyond the deployment's own. */
  private patienceFor(input: { placement: NlpLambdaPlacement; fresh: boolean }): Patience {
    const shared = this.options.config.securityGroupIds;
    const beyond = input.placement.securityGroupIds.some((group) => !shared.includes(group));
    if (!beyond) return "usual";
    return input.fresh ? "new_network" : "organization";
  }

  private ownImage(): { imageUri: string; imageOrder: number | undefined } {
    return { imageUri: this.options.config.imageUri, imageOrder: this.options.config.imageOrder };
  }

  private async tryReadConfiguration(functionName: string): Promise<FunctionConfiguration | null> {
    try {
      const response = await this.options.lambda.send(
        new GetFunctionCommand({ FunctionName: functionName }),
      );

      return response.Configuration ?? null;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  private async createFunction(input: {
    placement: NlpLambdaPlacement;
    projectId: string;
  }): Promise<FunctionConfiguration> {
    const { config } = this.options;
    const { functionName } = input.placement;
    this.options.logger?.info(
      { projectId: input.projectId },
      "creating the project's studio Lambda",
    );

    let created: FunctionConfiguration;
    try {
      created = await this.options.lambda.send(
        new CreateFunctionCommand({
          FunctionName: functionName,
          Role: config.roleArn,
          Code: { ImageUri: config.imageUri },
          PackageType: "Image",
          Timeout: LAMBDA_INVOCATION_TIMEOUT_SECONDS,
          MemorySize: NLP_LAMBDA_MEMORY_SIZE_MB,
          Architectures: ["arm64"],
          VpcConfig: {
            SubnetIds: [...config.subnetIds],
            SecurityGroupIds: [...input.placement.securityGroupIds],
          },
          Environment: { Variables: buildStudioLambdaEnvironment(config) },
          Tags: { Project: "langwatch", Type: "optimization-studio", ...this.imageOrderTag() },
        }),
      );
    } catch (error) {
      // Another pod won the race. The function it created is the answer.
      if (!isAlreadyExists(error) && !isUpdateInProgress(error)) throw error;
      const raced = await this.tryReadConfiguration(functionName);
      if (!raced) throw error;

      return raced;
    }

    await this.carryStop({ placement: input.placement, projectId: input.projectId });
    await this.ensureLogGroup(functionName);

    return created;
  }

  /** A function beside a stopped one of its project is stopped too (ADR-209); safe to repeat. */
  private async carryStop(input: {
    placement: NlpLambdaPlacement;
    projectId: string;
  }): Promise<void> {
    const { functionName } = input.placement;
    const plain = nlpLambdaFunctionName({ projectId: input.projectId });
    const siblings =
      input.placement.siblingFunctionNames ?? (functionName === plain ? [] : [plain]);
    const anyStopped = async () => {
      for (const sibling of siblings) if (await this.stopped(sibling)) return true;
      return false;
    };
    if (!(await anyStopped())) return;
    await this.options.lambda.send(
      new PutFunctionConcurrencyCommand({
        FunctionName: functionName,
        ReservedConcurrentExecutions: 0,
      }),
    );
    // A resume that ran between the read and the write cleared the others: undo the write.
    if (!(await anyStopped())) {
      await this.options.lambda.send(
        new DeleteFunctionConcurrencyCommand({ FunctionName: functionName }),
      );
    }
  }

  private async stopped(functionName: string): Promise<boolean> {
    try {
      const answer = await this.options.lambda.send(
        new GetFunctionConcurrencyCommand({ FunctionName: functionName }),
      );
      return answer.ReservedConcurrentExecutions === 0;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  /** Failing to file the log group must not fail the function that was created. */
  private async ensureLogGroup(functionName: string): Promise<void> {
    const logGroupName = `${LOG_GROUP_ROOT}${functionName}`;
    try {
      await this.options.logs.send(new CreateLogGroupCommand({ logGroupName }));
    } catch (error) {
      if (!isAlreadyExists(error)) {
        this.options.logger?.warn({ functionName, error }, "could not create the log group");

        return;
      }
    }

    try {
      await this.options.logs.send(
        new PutRetentionPolicyCommand({ logGroupName, retentionInDays: LOG_RETENTION_DAYS }),
      );
    } catch (error) {
      this.options.logger?.warn({ functionName, error }, "could not set the log retention");
    }
  }

  private imageOrderTag(): Record<string, string> {
    const order = this.options.config.imageOrder;

    return order === undefined ? {} : { [NLP_LAMBDA_IMAGE_ORDER_TAG]: String(order) };
  }

  /**
   * Brings an existing function's image, then its configuration, up to date,
   * unless a newer release already moved it (that pod owns both) or this pod
   * cannot read or write the order that would protect the move.
   */
  private async sync(input: {
    functionName: string;
    existing: FunctionConfiguration;
    projectId: string;
    placement: NlpLambdaPlacement;
  }): Promise<{
    current: FunctionConfiguration;
    imageUri: string;
    imageOrder: number | undefined;
    unprotected?: boolean;
    moved?: boolean;
  }> {
    const read = () =>
      this.options.lambda.send(new GetFunctionCommand({ FunctionName: input.functionName }));
    let details = await read();
    let current = input.existing;

    // Before the rollout checks: the network follows from the name, whatever release owns it.
    const network = await this.placeNetwork({
      functionName: input.functionName,
      projectId: input.projectId,
      deployed: details.Configuration ?? input.existing,
      placement: input.placement,
    });
    if (network === "moved") {
      // The rollout checks below read the function as it is after the move.
      await this.pollUntilReady(
        input.functionName,
        this.patienceFor({ placement: input.placement, fresh: true }),
      );
      details = await read();
      current = details.Configuration ?? current;
    }

    const rolled = await this.rollOut({ ...input, details, current });
    // A move left for the next run still lets the image and the settings land now.
    if (network === "lacking") return { ...rolled, unprotected: true };
    return network === "moved" ? { ...rolled, moved: true } : rolled;
  }

  /** The image and the configuration, unless a newer release or an unreadable order forbids it. */
  private async rollOut(input: {
    functionName: string;
    existing: FunctionConfiguration;
    projectId: string;
    details: GetFunctionCommandOutput;
    current: FunctionConfiguration;
  }): Promise<{
    current: FunctionConfiguration;
    imageUri: string;
    imageOrder: number | undefined;
    unprotected?: boolean;
  }> {
    const { config } = this.options;
    const { details } = input;
    let { current } = input;
    const recorded = recordedImageOrder(details.Tags);
    const left = {
      current,
      imageUri: details.Code?.ImageUri ?? config.imageUri,
      imageOrder: recorded.kind === "recorded" ? recorded.order : void 0,
    };

    const standing = studioLambdaRolloutStanding({
      ours: config.imageOrder,
      tags: details.Tags,
      tagsUnreadable: details.TagsError !== undefined,
    });
    if (standing === "behind") {
      this.options.logger?.info(
        { projectId: input.projectId, imageOrder: config.imageOrder },
        "a newer release owns the studio Lambda; leaving it as it is",
      );

      return left;
    }

    // Filed under this pod's own image so its cache serves it until the short retry window ends.
    const unprotected = { current, ...this.ownImage(), unprotected: true };
    const leftUnmoved = async () => {
      await this.dropRemovedEnvironment({
        functionName: input.functionName,
        projectId: input.projectId,
        deployed: details.Configuration ?? input.existing,
      });

      return unprotected;
    };
    if (standing === "unknown") {
      this.options.logger?.warn(
        { projectId: input.projectId, tagsError: details.TagsError },
        "could not read the studio Lambda's tags; leaving it as it is",
      );

      return leftUnmoved();
    }

    // Recorded before the image moves, so a pod still on the older release
    // that reads the function mid-update already sees it is behind.
    if (standing === "ahead") {
      const tagged = await this.recordImageOrder({
        functionArn: details.Configuration?.FunctionArn ?? input.existing.FunctionArn,
        projectId: input.projectId,
      });
      if (!tagged) return leftUnmoved();
    }

    const deployedImage = details.Code?.ImageUri;
    let revisionId = (details.Configuration ?? input.existing).RevisionId;
    if (deployedImage && deployedImage !== config.imageUri) {
      const updated = await this.updateImage({
        functionName: input.functionName,
        projectId: input.projectId,
      });
      if (updated) {
        current = updated;
        revisionId = updated.RevisionId;
      }
    }

    // Read before either update and still a correct baseline: an image update
    // never changes the environment or the memory size.
    const reconciled = await this.reconcile({
      functionName: input.functionName,
      projectId: input.projectId,
      deployed: details.Configuration ?? input.existing,
      revisionId,
    });
    if (reconciled.kind === "blocked") return unprotected;

    return {
      current: reconciled.kind === "updated" ? reconciled.configuration : current,
      ...this.ownImage(),
    };
  }

  /**
   * Puts the function in its placement's network. A refused move fails the run when the function
   * keeps a group the map gives another organization, and leaves it for the next run otherwise.
   */
  private async placeNetwork(input: {
    functionName: string;
    projectId: string;
    deployed: FunctionConfiguration;
    placement: NlpLambdaPlacement;
  }): Promise<"level" | "moved" | "lacking"> {
    const { subnetIds } = this.options.config;
    const { securityGroupIds } = input.placement;
    const foreign = input.placement.foreignSecurityGroupIds ?? [];
    const placed = (configuration: FunctionConfiguration | null | undefined) =>
      sameSet(configuration?.VpcConfig?.SecurityGroupIds ?? [], securityGroupIds) &&
      sameSet(configuration?.VpcConfig?.SubnetIds ?? [], subnetIds);
    let deployedGroups = input.deployed.VpcConfig?.SecurityGroupIds ?? [];
    if (placed(input.deployed)) return "level";

    try {
      await this.options.lambda.send(
        new UpdateFunctionConfigurationCommand({
          FunctionName: input.functionName,
          RevisionId: input.deployed.RevisionId,
          VpcConfig: { SubnetIds: [...subnetIds], SecurityGroupIds: [...securityGroupIds] },
        }),
      );

      return "moved";
    } catch (error) {
      // Another pod's update landed or is landing: judge the network it leaves, not the old read.
      if (isUpdateInProgress(error) || nameOf(error) === "PreconditionFailedException") {
        await this.pollUntilReady(
          input.functionName,
          this.patienceFor({ placement: input.placement, fresh: true }),
        );
        const now = await this.tryReadConfiguration(input.functionName);
        if (placed(now)) return "moved";
        deployedGroups = now?.VpcConfig?.SecurityGroupIds ?? deployedGroups;
      }
      if (deployedGroups.some((group) => foreign.includes(group))) {
        throw new Error(
          `The studio Lambda ${input.functionName} sits in a network its name does not give it, and moving it was refused.`,
          { cause: error },
        );
      }
      this.options.logger?.warn(
        { projectId: input.projectId, error },
        "could not move the studio Lambda to its network; the next run tries again",
      );

      return "lacking";
    }
  }

  /**
   * Whatever release owns the function, none puts a removed variable back, so
   * removing one is safe where the order is unknown. Every other variable is
   * kept, and the write lands only on the revision that was read.
   */
  private async dropRemovedEnvironment(input: {
    functionName: string;
    projectId: string;
    deployed: FunctionConfiguration;
  }): Promise<void> {
    const { kept, carriedRemoved } = withoutRemovedEnvironment(
      input.deployed.Environment?.Variables,
    );
    if (!carriedRemoved) return;

    try {
      await this.options.lambda.send(
        new UpdateFunctionConfigurationCommand({
          FunctionName: input.functionName,
          RevisionId: input.deployed.RevisionId,
          Environment: { Variables: kept },
        }),
      );
    } catch (error) {
      this.options.logger?.warn(
        { projectId: input.projectId, error },
        "could not remove the engine hop's shared secret from the studio Lambda; leaving it as it is",
      );
    }
  }

  /** An image moved without its order would be reverted by the older release, so none moves. */
  private async recordImageOrder(input: {
    functionArn: string | undefined;
    projectId: string;
  }): Promise<boolean> {
    if (!input.functionArn) return false;
    try {
      await this.options.lambda.send(
        new TagResourceCommand({ Resource: input.functionArn, Tags: this.imageOrderTag() }),
      );

      return true;
    } catch (error) {
      this.options.logger?.warn(
        { projectId: input.projectId, error },
        "could not record the image order on the studio Lambda; leaving it as it is",
      );

      return false;
    }
  }

  private async updateImage(input: {
    functionName: string;
    projectId: string;
  }): Promise<FunctionConfiguration | null> {
    const { functionName, projectId } = input;
    try {
      const updated = await this.options.lambda.send(
        new UpdateFunctionCodeCommand({
          FunctionName: functionName,
          ImageUri: this.options.config.imageUri,
        }),
      );
      // AWS refuses a configuration update while a code update is in flight,
      // so the image must land before the reconcile that follows it.
      await this.pollUntilReady(functionName);

      return updated;
    } catch (error) {
      if (isUpdateInProgress(error)) {
        this.options.logger?.info({ projectId }, "another update is in flight; leaving the image");

        return null;
      }
      throw error;
    }
  }

  private async reconcile(input: {
    functionName: string;
    projectId: string;
    deployed: FunctionConfiguration;
    revisionId: string | undefined;
  }): Promise<
    | { kind: "level" }
    | { kind: "updated"; configuration: FunctionConfiguration }
    | { kind: "blocked" }
  > {
    const desired = buildStudioLambdaEnvironment(this.options.config);
    const { kept: withoutRemoved, carriedRemoved } = withoutRemovedEnvironment(
      input.deployed.Environment?.Variables,
    );
    const { kept: deployedEnv, carriedUndesired } = withoutUndesiredFence({
      variables: withoutRemoved,
      desired,
    });
    const drifted =
      carriedRemoved ||
      carriedUndesired ||
      Object.entries(desired).some(([key, value]) => deployedEnv[key] !== value) ||
      input.deployed.MemorySize !== NLP_LAMBDA_MEMORY_SIZE_MB ||
      input.deployed.Timeout !== LAMBDA_INVOCATION_TIMEOUT_SECONDS;
    if (!drifted) return { kind: "level" };

    try {
      const configuration = await this.options.lambda.send(
        new UpdateFunctionConfigurationCommand({
          FunctionName: input.functionName,
          // Merged rather than replaced, on the revision that was read: a
          // variable set out of band is not this code's to clobber.
          RevisionId: input.revisionId,
          Environment: { Variables: { ...deployedEnv, ...desired } },
          MemorySize: NLP_LAMBDA_MEMORY_SIZE_MB,
          Timeout: LAMBDA_INVOCATION_TIMEOUT_SECONDS,
        }),
      );

      return { kind: "updated", configuration };
    } catch (error) {
      if (isUpdateInProgress(error) || nameOf(error) === "PreconditionFailedException") {
        this.options.logger?.info(
          { projectId: input.projectId },
          "another update is in flight or landed since the read; leaving the configuration",
        );

        return { kind: "blocked" };
      }
      throw error;
    }
  }

  private async pollUntilReady(functionName: string, patience: Patience = "usual"): Promise<void> {
    const wait = this.options.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const now = this.options.now ?? (() => nowInstant().epochMilliseconds);
    // A point in time, so slow reads count against it as well as the pauses between them.
    const deadline = patience === "new_network" ? now() + NEW_NETWORK_READY_DEADLINE_MS : undefined;
    for (let attempt = 0; deadline !== undefined || attempt < READY_POLL_ATTEMPTS; attempt += 1) {
      if (isReady({ functionName, config: await this.tryReadConfiguration(functionName) })) return;
      if (deadline !== undefined && now() >= deadline) throw new WorkflowRunnerStartingError();
      const left = deadline === undefined ? READY_POLL_INTERVAL_MS : deadline - now();
      await wait(Math.min(READY_POLL_INTERVAL_MS, left));
    }

    // A move that is still landing reads as an update in progress on the next run.
    if (patience === "organization") throw new WorkflowRunnerStartingError();
    throw new Error(`The studio Lambda ${functionName} was still not ready after the poll window.`);
  }
}

/** True once the function answers; throws when it is gone or failed to start. */
function isReady({
  functionName,
  config,
}: {
  functionName: string;
  config: FunctionConfiguration | null;
}): boolean {
  if (!config) {
    throw new Error(`The studio Lambda ${functionName} disappeared while it was starting.`);
  }
  if (config.State === "Failed" || config.LastUpdateStatus === "Failed") {
    throw new Error(
      `The studio Lambda ${functionName} did not start: ${
        config.StateReason ?? config.LastUpdateStatusReason ?? "AWS gave no reason"
      }`,
    );
  }

  return config.State === "Active" && config.LastUpdateStatus === "Successful";
}

function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : "";
}

function isNotFound(error: unknown): boolean {
  return nameOf(error) === "ResourceNotFoundException";
}

function isAlreadyExists(error: unknown): boolean {
  return (
    nameOf(error) === "ResourceAlreadyExistsException" ||
    nameOf(error) === "ResourceConflictException" ||
    (error instanceof Error && error.message.includes("already exist"))
  );
}

function isUpdateInProgress(error: unknown): boolean {
  return (
    nameOf(error) === "ResourceConflictException" ||
    (error instanceof Error && error.message.includes("An update is in progress"))
  );
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}
