/**
 * @see modules/model-provider/specs/model-provider-eu-residency.feature
 */
import { platformProviderChainOf } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { PlatformProviderChainService } from "../../services/platform-provider-chain.service.ts";
import {
  isEuAwsRegion,
  isEuGoogleLocation,
  platformChainUnderResidency,
} from "../platform-chain-residency.rules.ts";

const CREDENTIALS = {
  anthropic: "sk-ant",
  gemini: "g-key",
  openai: "sk-openai",
  bedrock: "AKIA",
  vertex_ai: '{"type":"service_account","project_id":"p"}',
};

const providersOf = (chain: readonly { provider: string }[]) => chain.map((e) => e.provider);

describe("platformChainUnderResidency", () => {
  /** @scenario "Without a residency setting the chain is unchanged" */
  it("offers every provider holding a credential under any residency", () => {
    const chain = platformProviderChainOf(CREDENTIALS);

    const result = platformChainUnderResidency({ chain, policy: { residency: "any" } });

    expect(providersOf(result.chain)).toEqual(providersOf(chain));
    expect(result.dropped).toEqual([]);
  });

  /** @scenario "Without a residency setting the chain is unchanged" */
  it("names the Bedrock row's region under any residency, us-east-1 when none is set", () => {
    const chain = platformProviderChainOf({ bedrock: "AKIA", openai: "sk" });
    const rowOf = (provider: string, bedrockRegion?: string) =>
      platformChainUnderResidency({
        chain,
        policy: { residency: "any", bedrockRegion },
      }).chain.find((entry) => entry.provider === provider);

    expect(rowOf("bedrock")?.extraKeys).toEqual({ AWS_REGION_NAME: "us-east-1" });
    expect(rowOf("bedrock", "ap-southeast-2")?.extraKeys).toEqual({
      AWS_REGION_NAME: "ap-southeast-2",
    });
    expect(rowOf("openai")?.extraKeys).toBeUndefined();
  });

  /** @scenario "EU residency sends the OpenAI and Azure rows to the endpoint the operator placed" */
  it("pins OpenAI to its EU host by default, or to the https endpoint named", () => {
    const chain = platformProviderChainOf({ openai: "sk" });
    const at = (openAiBaseUrl?: string) =>
      platformChainUnderResidency({ chain, policy: { residency: "eu", openAiBaseUrl } });

    expect(at().chain[0]?.extraKeys).toEqual({ OPENAI_BASE_URL: "https://eu.api.openai.com/v1" });
    expect(at("https://proxy.example.eu/v1").chain[0]?.extraKeys).toEqual({
      OPENAI_BASE_URL: "https://proxy.example.eu/v1",
    });
    expect(at("http://proxy.example.eu/v1").chain).toEqual([]);
  });

  /** @scenario "EU residency sends the OpenAI and Azure rows to the endpoint the operator placed" */
  it("keeps Azure only with an https resource endpoint, which the row carries", () => {
    const chain = platformProviderChainOf({ azure: "az" });
    const at = (azureOpenAiEndpoint?: string) =>
      platformChainUnderResidency({ chain, policy: { residency: "eu", azureOpenAiEndpoint } });

    expect(at("https://lw.openai.azure.com").chain[0]?.extraKeys).toEqual({
      AZURE_OPENAI_ENDPOINT: "https://lw.openai.azure.com",
    });
    expect(at().chain).toEqual([]);
    expect(providersOf(at().dropped)).toEqual(["azure"]);
  });

  /** @scenario "EU residency drops Anthropic direct and every provider with no EU pin" */
  it("leaves out Anthropic and Gemini with why, and keeps OpenAI", () => {
    const chain = platformProviderChainOf({ anthropic: "a", gemini: "g", openai: "o" });

    const result = platformChainUnderResidency({ chain, policy: { residency: "eu" } });

    expect(providersOf(result.chain)).toEqual(["openai"]);
    expect(providersOf(result.dropped).toSorted()).toEqual(["anthropic", "gemini"]);
    expect(result.dropped.every((drop) => drop.reason.length > 0)).toBe(true);
  });

  /** @scenario "EU residency pins the Bedrock row to an EU region" */
  it("pins Bedrock to eu-central-1 when no region is set, or to the EU region named", () => {
    const chain = platformProviderChainOf({ bedrock: "AKIA" });

    const unset = platformChainUnderResidency({ chain, policy: { residency: "eu" } });
    const named = platformChainUnderResidency({
      chain,
      policy: { residency: "eu", bedrockRegion: "eu-west-1" },
    });

    expect(unset.chain[0]?.extraKeys).toEqual({ AWS_REGION_NAME: "eu-central-1" });
    expect(named.chain[0]?.extraKeys).toEqual({ AWS_REGION_NAME: "eu-west-1" });
  });

  /** @scenario "EU residency pins the Bedrock row to an EU region" */
  it("leaves Bedrock out when the region named is outside the EU", () => {
    const chain = platformProviderChainOf({ bedrock: "AKIA" });

    const result = platformChainUnderResidency({
      chain,
      policy: { residency: "eu", bedrockRegion: "us-east-1" },
    });

    expect(result.chain).toEqual([]);
    expect(providersOf(result.dropped)).toEqual(["bedrock"]);
  });

  /** @scenario "EU residency keeps the Vertex row only in an EU location" */
  it("keeps Vertex in an EU location with its location and project, and drops it otherwise", () => {
    const chain = platformProviderChainOf({ vertex_ai: CREDENTIALS.vertex_ai });
    const at = (vertexLocation: string | undefined) =>
      platformChainUnderResidency({
        chain,
        policy: { residency: "eu", vertexLocation, vertexProject: "lw-prod" },
      });

    expect(at("europe-west4").chain[0]?.extraKeys).toEqual({
      VERTEXAI_LOCATION: "europe-west4",
      VERTEXAI_PROJECT: "lw-prod",
    });
    expect(at(undefined).chain).toEqual([]);
    expect(at("us-central1").chain).toEqual([]);
    expect(at("global").chain).toEqual([]);
  });

  /** @scenario "EU residency keeps the Vertex row only in an EU location" */
  it.each([
    ["europe-west4", true],
    ["europe-north1", true],
    ["eu", true],
    ["europe-west2", false],
    ["europe-west6", false],
    ["europe", false],
    ["us-central1", false],
    ["global", false],
  ])("reads Google location %s as EU: %s", (location, isEu) => {
    expect(isEuGoogleLocation(location)).toBe(isEu);
  });

  /** @scenario "EU residency pins the Bedrock row to an EU region" */
  it.each([
    ["eu-central-1", true],
    ["eu-west-3", true],
    ["eu-west-2", false],
    ["eu-central-2", false],
    ["us-east-1", false],
    ["ap-southeast-1", false],
    ["europe-west4", false],
  ])("reads AWS region %s as EU: %s", (region, isEu) => {
    expect(isEuAwsRegion(region)).toBe(isEu);
  });
});

describe("PlatformProviderChainService under EU residency", () => {
  /** @scenario "EU residency keeps the Vertex row only in an EU location" */
  it("keeps the policy when a credential is added later, as the Vertex row is", () => {
    const service = PlatformProviderChainService.create({
      residency: "eu",
      vertexLocation: "europe-west4",
    })
      .with("anthropic", "sk-ant")
      .with("vertex_ai", CREDENTIALS.vertex_ai);

    expect(providersOf(service.chain())).toEqual(["vertex_ai"]);
    expect(providersOf(service.dropped())).toEqual(["anthropic"]);
  });
});
