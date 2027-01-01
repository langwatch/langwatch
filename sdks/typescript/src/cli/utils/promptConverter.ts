import { type PromptResponse, type UpdatePromptBody } from "@/client-sdk/services/prompts/types";

import type { LocalPromptConfig, MaterializedPrompt, RuntimeParameters } from "../types";
import {
  type CliOutput,
  DEFAULT_TEXT_OUTPUT,
  type LocalResponseFormat,
  outputsToResponseFormat,
  responseFormatToOutputs,
} from "./responseFormat";

type PromptOutputs = NonNullable<UpdatePromptBody["outputs"]>;

type PromptYamlContent = {
  model: string;
  modelParameters?: {
    temperature?: number;
    max_tokens?: number;
  };
  messages: {
    role: "system" | "user" | "assistant";
    content: string;
  }[];
  response_format?: LocalResponseFormat;
  parameters?: RuntimeParameters;
};

/**
 * Converts between the YAML `.prompt.yaml` format (GitHub's standard) and
 * this service's internal API schema, keeping the two evolvable independently.
 */
export class PromptConverter {
  /**
   * Converts a Prompt instance from the API service to the MaterializedPrompt format
   * used for saving to the .materialized directory.
   */
  static fromApiToMaterialized(prompt: PromptResponse): MaterializedPrompt {
    return {
      id: prompt.id,
      name: prompt.name,
      version: prompt.version,
      versionId: prompt.versionId,
      model: prompt.model,
      messages: prompt.messages,
      prompt: prompt.prompt,
      temperature: prompt.temperature,
      maxTokens: prompt.maxTokens,
      inputs: prompt.inputs,
      outputs: prompt.outputs,
      parameters: prompt.parameters ?? {},
      updatedAt: prompt.updatedAt,
    };
  }

  /**
   * Converts a MaterializedPrompt to the YAML content structure
   * for saving to .prompt.yaml files.
   */
  static fromMaterializedToYaml(prompt: MaterializedPrompt): PromptYamlContent {
    const result: PromptYamlContent = {
      model: prompt.model,
      messages: prompt.messages,
    };

    if (Object.keys(prompt.parameters ?? {}).length > 0) {
      result.parameters = prompt.parameters;
    }

    // Add modelParameters if temperature or maxTokens exist. The server is the
    // source of truth for which sampling parameters a model accepts and omits
    // the ones it would reject (e.g. temperature on the gpt-5 family), so we
    // simply mirror what the API returned — never inject a default here.
    if (prompt.temperature !== undefined || prompt.maxTokens !== undefined) {
      result.modelParameters = {};
      if (prompt.temperature !== undefined) {
        result.modelParameters.temperature = prompt.temperature;
      }
      if (prompt.maxTokens !== undefined) {
        result.modelParameters.max_tokens = prompt.maxTokens;
      }
    }

    // Reconstruct the structured-output block from the platform outputs so a
    // pull never drops a response_format the user configured. Inverse of the
    // push direction in pushPrompts.
    const responseFormat = outputsToResponseFormat(
      prompt.outputs as CliOutput[] | undefined,
      prompt.name,
    );
    if (responseFormat) {
      result.response_format = responseFormat;
    }

    return result;
  }

  /**
   * The platform outputs of a local file: the exact inverse of the
   * `response_format` a pull writes, or the plain text output without one.
   */
  static outputsFromLocal(responseFormat: unknown): PromptOutputs {
    return (responseFormatToOutputs(responseFormat) ?? [DEFAULT_TEXT_OUTPUT]) as PromptOutputs;
  }

  /**
   * Converts a LocalPromptConfig (loaded from YAML) to the format
   * expected by the API service for upserting.
   */
  static fromLocalToApiFormat(
    config: LocalPromptConfig,
  ): Omit<UpdatePromptBody, "commitMessage"> & { parameters?: RuntimeParameters } {
    return {
      model: config.model,
      temperature: config.modelParameters?.temperature,
      maxTokens: config.modelParameters?.max_tokens,
      messages: config.messages,
      outputs: PromptConverter.outputsFromLocal(config.response_format),
      parameters: config.parameters ?? {},
    };
  }

  /**
   * Extracts the system prompt from messages array.
   * Used when converting to API format that separates system prompt from messages.
   */
  static extractSystemPrompt(messages: { role: string; content: string }[]): string {
    return messages.find((m) => m.role === "system")?.content ?? "";
  }

  /**
   * Filters out system messages from the messages array.
   * Used when converting to API format that handles system prompt separately.
   */
  static filterNonSystemMessages(
    messages: {
      role: "system" | "user" | "assistant";
      content: string;
    }[],
  ): { role: "user" | "assistant"; content: string }[] {
    return messages.filter((m) => m.role !== "system") as {
      role: "user" | "assistant";
      content: string;
    }[];
  }
}
