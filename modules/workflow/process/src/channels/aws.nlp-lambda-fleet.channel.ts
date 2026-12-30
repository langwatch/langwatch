/**
 * The AWS half of the NLP Lambda sweep: Lambda for the functions, CloudWatch
 * Logs for when each last spoke. Every "not found" is answered as an absence
 * rather than raised — a fleet that changed under a sweep is the normal case.
 */
import type { CloudWatchLogsClient } from "@aws-sdk/client-cloudwatch-logs";
import {
  DeleteLogGroupCommand,
  DescribeLogGroupsCommand,
  DescribeLogStreamsCommand,
} from "@aws-sdk/client-cloudwatch-logs";
import type { LambdaClient } from "@aws-sdk/client-lambda";
import {
  DeleteFunctionCommand,
  DeleteFunctionConcurrencyCommand,
  GetFunctionCommand,
  GetFunctionConcurrencyCommand,
  ListFunctionsCommand,
  PutFunctionConcurrencyCommand,
} from "@aws-sdk/client-lambda";
import type { Logger } from "@langwatch/observability";
import { Temporal, type Instant } from "@langwatch/time";

import type {
  NlpLambdaFleet,
  NlpLambdaFunction,
  NlpLambdaReservedConcurrency,
} from "../app/workflow.app.ts";

const LOG_GROUP_ROOT = "/aws/lambda/";

export class AwsNlpLambdaFleetChannel implements NlpLambdaFleet {
  static create(options: {
    lambda: LambdaClient;
    logs: CloudWatchLogsClient;
    logger?: Pick<Logger, "warn">;
  }): AwsNlpLambdaFleetChannel {
    return new AwsNlpLambdaFleetChannel(options.lambda, options.logs, options.logger);
  }

  private constructor(
    private readonly lambda: LambdaClient,
    private readonly logs: CloudWatchLogsClient,
    private readonly logger: Pick<Logger, "warn"> | undefined,
  ) {}

  async listFunctions({
    namePrefix,
  }: {
    namePrefix: string;
  }): Promise<readonly NlpLambdaFunction[]> {
    const found: NlpLambdaFunction[] = [];
    let marker: string | undefined;
    do {
      const page = await this.lambda.send(
        new ListFunctionsCommand(marker ? { Marker: marker } : {}),
      );
      for (const fn of page.Functions ?? []) {
        if (fn.FunctionName?.startsWith(namePrefix)) found.push({ name: fn.FunctionName });
      }
      marker = page.NextMarker;
    } while (marker);
    return found;
  }

  async findLastActivityAt({ functionName }: { functionName: string }): Promise<Instant | null> {
    const logGroupName = `${LOG_GROUP_ROOT}${functionName}`;
    try {
      const response = await this.logs.send(
        new DescribeLogStreamsCommand({ logGroupName, orderBy: "LastEventTime", limit: 1 }),
      );
      const timestamp = response.logStreams?.[0]?.lastEventTimestamp;
      return timestamp ? Temporal.Instant.fromEpochMilliseconds(timestamp) : null;
    } catch (error) {
      if (!isNotFound(error)) throw error;
      this.logger?.warn({ logGroupName }, "no log group for an NLP Lambda");
      return null;
    }
  }

  async functionExists({ functionName }: { functionName: string }): Promise<boolean> {
    try {
      await this.lambda.send(new GetFunctionCommand({ FunctionName: functionName }));
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  async deleteFunction({ functionName }: { functionName: string }): Promise<void> {
    try {
      await this.lambda.send(new DeleteFunctionCommand({ FunctionName: functionName }));
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  async getReservedConcurrency({
    functionName,
  }: {
    functionName: string;
  }): Promise<NlpLambdaReservedConcurrency> {
    try {
      const response = await this.lambda.send(
        new GetFunctionConcurrencyCommand({ FunctionName: functionName }),
      );
      const reserved = response.ReservedConcurrentExecutions;
      return reserved === undefined ? { kind: "unreserved" } : { kind: "reserved", reserved };
    } catch (error) {
      if (isNotFound(error)) return { kind: "absent" };
      throw error;
    }
  }

  async setReservedConcurrency({
    functionName,
    reserved,
  }: {
    functionName: string;
    reserved: 0;
  }): Promise<boolean> {
    try {
      await this.lambda.send(
        new PutFunctionConcurrencyCommand({
          FunctionName: functionName,
          ReservedConcurrentExecutions: reserved,
        }),
      );
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  async clearReservedConcurrency({ functionName }: { functionName: string }): Promise<boolean> {
    try {
      await this.lambda.send(new DeleteFunctionConcurrencyCommand({ FunctionName: functionName }));
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  async listLogGroups({ namePrefix }: { namePrefix: string }): Promise<readonly string[]> {
    const response = await this.logs.send(
      new DescribeLogGroupsCommand({ logGroupNamePrefix: `${LOG_GROUP_ROOT}${namePrefix}` }),
    );
    return (response.logGroups ?? [])
      .map((group) => group.logGroupName)
      .filter((name): name is string => name !== undefined)
      .map((name) => name.slice(LOG_GROUP_ROOT.length));
  }

  async deleteLogGroup({ functionName }: { functionName: string }): Promise<void> {
    try {
      await this.logs.send(
        new DeleteLogGroupCommand({ logGroupName: `${LOG_GROUP_ROOT}${functionName}` }),
      );
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
}

function isNotFound(error: unknown): boolean {
  return (error as { name?: string })?.name === "ResourceNotFoundException";
}
