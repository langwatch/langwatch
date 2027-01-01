import {
  apiKeyHeaderValue,
  headersToSend,
  DEFAULT_AZURE_API_VERSION,
  DEFAULT_AZURE_GATEWAY_API_VERSION,
  expandLatestAlias,
  isCodexModel,
  isGoogleLocation,
  isGoogleProject,
  isServiceAccountKey,
  ModelProviderInvalidError,
  ModelProviderNotFoundError,
  ModelRestrictedForExecutionError,
  lookUpMappedDeployment,
  modelProviderExecutionParametersSchema,
  modelProviderExecutionPrepareInputSchema,
  translateModelIdForLitellm,
  type ModelProvider,
  type ModelProviderExecution,
  type ModelProviderExecutionParameters,
  type ModelProviderExecutionPrepareInput,
} from "@langwatch/model-provider-contract";

import type { ModelProviderQueryService } from "./model-provider-query.service.ts";
import type { ModelProviderCatalog } from "./registry-model-provider-catalog.service.ts";

type ModelProviderExecutionOptions = {
  query: ModelProviderQueryService;
  catalog: ModelProviderCatalog;
  allowAmbientBedrockCredentials?: boolean;
};

/** A row saved before the format was checked on save is refused here, naming the field. */
function assertGooglePlace({ project, location }: { project?: string; location?: string }): void {
  if (project && !isGoogleProject(project)) {
    throw new ModelProviderInvalidError("The provider's project is not a Google Cloud project");
  }
  if (location && !isGoogleLocation(location)) {
    throw new ModelProviderInvalidError("The provider's location is not a Google Cloud location");
  }
}

/** Builds the one portable execution parameter shape used by every runner. */
export class ModelProviderExecutionService {
  private constructor(private readonly options: ModelProviderExecutionOptions) {}

  static create(options: ModelProviderExecutionOptions): ModelProviderExecutionService {
    return new ModelProviderExecutionService(options);
  }

  async prepare(
    input: ModelProviderExecutionPrepareInput,
  ): Promise<ModelProviderExecutionParameters> {
    const parsed = modelProviderExecutionPrepareInputSchema.parse(input);
    // A stored `<provider>/latest` or `<provider>/latest-mini` alias resolves to the concrete
    // model here, at the last stop before the wire. The pickers resolve it on their own, but
    // the prompts API, the CLI and agent-written configs store the alias verbatim, and no
    // provider knows the word "latest". Runs before the serving-row selection so the row is
    // picked for the concrete model. A concrete id passes through unchanged.
    const model = expandLatestAlias(parsed.model);
    this.assertCodexCanNotExecute(model, null);
    const provider = await this.resolveProvider({ ...parsed, model });
    return this.prepareFor({ provider, model, projectId: parsed.projectId });
  }

  /**
   * The parameters for one stored row, addressed by its id rather than through the
   * `mp_` wire prefix, which seeded and KSUID-minted rows (`provider_…`) never carry.
   */
  async prepareRow(input: {
    id: string;
    model: string;
    projectId: string;
  }): Promise<ModelProviderExecutionParameters> {
    const provider = await this.options.query.getByIdForProject({
      id: input.id,
      projectId: input.projectId,
    });
    const model = expandLatestAlias(`${provider.provider}/${input.model}`);
    return this.prepareFor({ provider, model, projectId: input.projectId });
  }

  private async prepareFor({
    provider,
    model,
    projectId,
  }: {
    provider: ModelProvider | ModelProviderExecution;
    model: string;
    projectId: string;
  }): Promise<ModelProviderExecutionParameters> {
    this.assertCodexCanNotExecute(model, provider.provider);

    const parameters = this.baseParameters(model, provider.provider);
    this.addApiParameters(parameters, provider);
    this.addVertexParameters(parameters, provider);
    this.addGeminiParameters(parameters, provider);
    this.addBedrockParameters(parameters, provider);
    this.addAzureParameters(parameters, provider);

    const resolved = await this.options.catalog.prepareExecution({
      parameters,
      projectId,
      model,
      provider: provider.provider,
    });

    return modelProviderExecutionParametersSchema.parse(resolved);
  }

  private async resolveProvider(
    input: ModelProviderExecutionPrepareInput,
  ): Promise<ModelProvider | ModelProviderExecution> {
    const reference = ModelProviderExecutionService.parseModelReference(input.model);
    if (!reference) {
      throw new ModelProviderInvalidError(
        "Model references must include both a provider and model name.",
      );
    }

    if (reference.kind === "row") {
      return this.options.query.getByIdForProject({
        id: reference.id,
        projectId: input.projectId,
      });
    }

    const providers = await this.options.query.getExecutionProviders({
      projectId: input.projectId,
    });
    const selected = providers[reference.provider];
    if (!selected) {
      throw new ModelProviderNotFoundError();
    }

    if (this.providerServesModel(selected, reference.model)) {
      return selected;
    }

    return (
      (await this.options.query.findRowServingModel({
        projectId: input.projectId,
        provider: selected.provider,
        model: reference.model,
      })) ?? selected
    );
  }

  private assertCodexCanNotExecute(model: string, provider: string | null): void {
    if (isCodexModel(model) || provider === "openai_codex") {
      throw new ModelRestrictedForExecutionError({ model, provider });
    }
  }

  private baseParameters(model: string, provider: string): ModelProviderExecutionParameters {
    const modelName = ModelProviderExecutionService.modelNameForProvider(model, provider);

    return {
      model: translateModelIdForLitellm(modelName).replace("custom/", "openai/"),
    };
  }

  private addApiParameters(
    parameters: ModelProviderExecutionParameters,
    provider: ModelProvider | ModelProviderExecution,
  ): void {
    const definition = this.options.catalog.pickExecutionDefinition({
      provider: provider.provider,
    });
    const apiKey = definition ? this.executionValue(provider, definition.apiKey) : null;
    if (apiKey && provider.provider !== "vertex_ai") {
      parameters.api_key = apiKey;
    }

    // The generic `base_url` key is the gateway wire's own fallback (gateway-config-wire.rules.ts).
    const endpoint =
      (definition?.endpointKey ? this.executionValue(provider, definition.endpointKey) : null) ??
      this.storedExecutionValue(provider, "base_url");
    if (!endpoint) {
      return;
    }

    parameters.api_base =
      provider.provider === "anthropic" ? endpoint.replace(/\/v1\/?$/, "") : endpoint;
  }

  private addVertexParameters(
    parameters: ModelProviderExecutionParameters,
    provider: ModelProvider | ModelProviderExecution,
  ): void {
    if (provider.provider !== "vertex_ai") {
      return;
    }

    // Only the row's own service account is sent. With none, the "invalid" sentinel makes the
    // gateway refuse the call instead of signing in with the deployment's Google login.
    const definition = this.options.catalog.pickExecutionDefinition({
      provider: provider.provider,
    });
    const credentials = definition ? this.storedExecutionValue(provider, definition.apiKey) : null;
    // A row saved before keys were checked on write is checked again here.
    if (credentials !== null && !isServiceAccountKey(credentials)) {
      throw new ModelProviderInvalidError(
        'Vertex AI credentials must be a Google Cloud service account key in JSON ("type": "service_account")',
      );
    }
    parameters.vertex_credentials = credentials ?? "invalid";
    const project = this.executionValue(provider, "VERTEXAI_PROJECT")?.trim();
    const location = this.executionValue(provider, "VERTEXAI_LOCATION")?.trim();
    assertGooglePlace({ project, location });
    parameters.vertex_project = project || "invalid";
    parameters.vertex_location = location || "invalid";
  }

  private addGeminiParameters(
    parameters: ModelProviderExecutionParameters,
    provider: ModelProvider | ModelProviderExecution,
  ): void {
    if (provider.provider !== "gemini") {
      return;
    }

    const storedApiKey = this.storedExecutionValue(provider, "GEMINI_API_KEY");
    const apiKey = storedApiKey ?? this.executionValue(provider, "GEMINI_API_KEY");
    if (!apiKey) {
      return;
    }

    const project = (
      storedApiKey
        ? this.storedExecutionValue(provider, "GEMINI_PROJECT")
        : this.executionValue(provider, "GEMINI_PROJECT")
    )?.trim();
    const location = (
      storedApiKey
        ? this.storedExecutionValue(provider, "GEMINI_LOCATION")
        : this.executionValue(provider, "GEMINI_LOCATION")
    )?.trim();
    if (project && location) {
      parameters.project_id = project;
      parameters.region = location;
    }
  }

  private addBedrockParameters(
    parameters: ModelProviderExecutionParameters,
    provider: ModelProvider | ModelProviderExecution,
  ): void {
    if (provider.provider !== "bedrock") {
      return;
    }

    delete parameters.api_key;
    const accessKeyId = this.executionValue(provider, "AWS_ACCESS_KEY_ID");
    const secretAccessKey = this.executionValue(provider, "AWS_SECRET_ACCESS_KEY");
    // A missing key gets a sentinel so no runner falls back to its own AWS identity,
    // unless the operator opted into ambient credentials and the row has no key pair.
    if (this.options.allowAmbientBedrockCredentials && !accessKeyId && !secretAccessKey) {
      delete parameters.aws_access_key_id;
      delete parameters.aws_secret_access_key;
    } else {
      parameters.aws_access_key_id = accessKeyId ?? "invalid";
      parameters.aws_secret_access_key = secretAccessKey ?? "invalid";
    }
    parameters.aws_region_name = this.executionValue(provider, "AWS_REGION_NAME") ?? "invalid";
  }

  private addAzureParameters(
    parameters: ModelProviderExecutionParameters,
    provider: ModelProvider | ModelProviderExecution,
  ): void {
    if (provider.provider !== "azure") {
      return;
    }

    const gatewayBaseUrl = this.executionValue(provider, "AZURE_API_GATEWAY_BASE_URL");
    if (gatewayBaseUrl) {
      this.keepOnlyStoredKeyForStoredGateway(parameters, provider);
      parameters.api_base = gatewayBaseUrl;
      parameters.use_azure_gateway = "true";
      parameters.api_version =
        this.executionValue(provider, "AZURE_API_GATEWAY_VERSION") ??
        DEFAULT_AZURE_GATEWAY_API_VERSION;
    } else {
      parameters.api_version =
        this.executionValue(provider, "AZURE_OPENAI_API_VERSION") ?? DEFAULT_AZURE_API_VERSION;
    }

    const model = parameters.model;
    if (!model) {
      throw new ModelProviderInvalidError("Execution parameters are missing a model.");
    }

    const mapped = lookUpMappedDeployment({
      deploymentMapping: provider.deploymentMapping,
      qualifiedModel: model,
    });
    if (mapped.kind === "mapped") {
      parameters.deployment = mapped.deployment;
    }

    if (provider.extraHeaders.length > 0) {
      parameters.extra_headers = JSON.stringify(headersToSend(provider.extraHeaders));
    }
  }

  /** A gateway URL the row saved is sent the key the row saved (or its `api-key` header), only. */
  private keepOnlyStoredKeyForStoredGateway(
    parameters: ModelProviderExecutionParameters,
    provider: ModelProvider | ModelProviderExecution,
  ): void {
    if (!this.storedExecutionValue(provider, "AZURE_API_GATEWAY_BASE_URL")) {
      return;
    }

    const storedKey =
      this.storedExecutionValue(provider, "AZURE_OPENAI_API_KEY") ||
      apiKeyHeaderValue(provider.extraHeaders);
    if (storedKey) {
      parameters.api_key = storedKey;
    } else {
      delete parameters.api_key;
    }
  }

  private executionValue(
    provider: ModelProvider | ModelProviderExecution,
    key: string | null,
  ): string | null {
    if (!key) {
      return null;
    }

    return this.options.catalog.pickExecutionValue({
      customKeys: provider.customKeys,
      key,
    });
  }

  private storedExecutionValue(
    provider: ModelProvider | ModelProviderExecution,
    key: string,
  ): string | null {
    return this.options.catalog.pickStoredExecutionValue({
      customKeys: provider.customKeys,
      key,
    });
  }

  private providerServesModel(provider: ModelProviderExecution, model: string): boolean {
    return (
      provider.models?.includes(model) === true ||
      provider.embeddingsModels?.includes(model) === true ||
      provider.customModels.some((candidate) => candidate.id === model) ||
      provider.customEmbeddingsModels.some((candidate) => candidate.id === model)
    );
  }

  private static parseModelReference(
    value: string,
  ): { kind: "provider"; provider: string; model: string } | { kind: "row"; id: string } | null {
    const separator = value.indexOf("/");
    if (separator <= 0 || separator === value.length - 1) {
      return null;
    }

    const prefix = value.slice(0, separator);
    const model = value.slice(separator + 1);
    if (prefix.startsWith("mp_")) {
      return { kind: "row", id: prefix };
    }

    return { kind: "provider", provider: prefix, model };
  }

  private static modelNameForProvider(model: string, provider: string): string {
    const reference = ModelProviderExecutionService.parseModelReference(model);
    if (!reference || reference.kind === "row") {
      const modelName = model.slice(model.indexOf("/") + 1);

      return `${provider}/${modelName}`;
    }

    return `${provider}/${reference.model}`;
  }
}
