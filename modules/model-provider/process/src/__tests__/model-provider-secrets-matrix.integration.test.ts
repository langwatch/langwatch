import {
  getSchemaShape,
  isSecretCredentialField,
  MASKED_KEY_PLACEHOLDER,
  modelProviders,
  type ModelProvider,
} from "@langwatch/model-provider-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * Every provider's credentials through every save shape, against real Postgres.
 * @vitest-environment node
 * @see specs/model-providers/provider-configuration.feature
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaModelProviderRepository } from "../repositories/prisma/prisma.model-provider.repository.ts";
import { ModelProviderAuthorizationService } from "../services/model-provider-authorization.service.ts";
import { ModelProviderCommandService } from "../services/model-provider-command.service.ts";
import { ModelProviderKeysService } from "../services/model-provider-keys.service.ts";
import { ModelProviderScopeService } from "../services/model-provider-scope.service.ts";
import { ModelProviderWriteAuthorizationService } from "../services/model-provider-write-authorization.service.ts";
import {
  DB_URL,
  IdentityModelProviderCredentialCodec,
  createPrismaProjects,
  TestModelProviderCatalog,
  createTenancyFixture,
  cleanupTenancyFixture,
  createTestPrismaClient,
  createTestAuthzApi,
  idService,
  lineageCollaborators,
  noopConnectionRateLimiter,
  noopOnboardingDefaults,
  testNamespace,
  type TenancyFixture,
} from "./support/model-provider-integration.support.ts";

type Header = { key: string; value: string };

/** One provider's stored row and the one secret the matrix varies. */
type Fixture = {
  provider: string;
  keys: Record<string, string>;
  /** The secret field each case types, leaves alone, masks or clears; none for a keyless shape. */
  secret?: string;
  typed?: string;
  /** Whether the provider still saves once that secret is removed. */
  secretOptional: boolean;
  /** The endpoint field a case may move, and where to. */
  endpoint?: { field: string; next: string };
  header: string;
};

const SERVICE_ACCOUNT = (id: string) =>
  JSON.stringify({ type: "service_account", project_id: "acme", private_key_id: id });

const HAND_FIXTURES: Record<string, Fixture> = {
  azure: {
    provider: "azure",
    keys: {
      AZURE_OPENAI_API_KEY: "az-stored",
      AZURE_OPENAI_ENDPOINT: "https://acme-a.openai.azure.com",
    },
    secret: "AZURE_OPENAI_API_KEY",
    secretOptional: true,
    endpoint: { field: "AZURE_OPENAI_ENDPOINT", next: "https://acme-b.openai.azure.com" },
    header: "x-acme",
  },
  "azure (API gateway)": {
    provider: "azure",
    keys: {
      AZURE_API_GATEWAY_BASE_URL: "https://gw-a.acme.example/openai",
      AZURE_API_GATEWAY_VERSION: "2024-06-01",
    },
    secretOptional: true,
    endpoint: { field: "AZURE_API_GATEWAY_BASE_URL", next: "https://gw-b.acme.example/openai" },
    header: "api-key",
  },
  openai: {
    provider: "openai",
    keys: { OPENAI_API_KEY: "sk-stored", OPENAI_BASE_URL: "https://llm-a.acme.example/v1" },
    secret: "OPENAI_API_KEY",
    secretOptional: true,
    endpoint: { field: "OPENAI_BASE_URL", next: "https://llm-b.acme.example/v1" },
    header: "x-acme",
  },
  anthropic: {
    provider: "anthropic",
    keys: { ANTHROPIC_API_KEY: "sk-ant-stored", ANTHROPIC_BASE_URL: "https://llm-a.acme.example" },
    secret: "ANTHROPIC_API_KEY",
    secretOptional: true,
    endpoint: { field: "ANTHROPIC_BASE_URL", next: "https://llm-b.acme.example" },
    header: "x-acme",
  },
  mistral: {
    provider: "mistral",
    keys: { MISTRAL_API_KEY: "mistral-stored", MISTRAL_BASE_URL: "https://llm-a.acme.example/v1" },
    secret: "MISTRAL_API_KEY",
    secretOptional: false,
    endpoint: { field: "MISTRAL_BASE_URL", next: "https://llm-b.acme.example/v1" },
    header: "x-acme",
  },
  custom: {
    provider: "custom",
    keys: { CUSTOM_API_KEY: "custom-stored", CUSTOM_BASE_URL: "https://vllm-a.acme.example/v1" },
    secret: "CUSTOM_API_KEY",
    secretOptional: true,
    endpoint: { field: "CUSTOM_BASE_URL", next: "https://vllm-b.acme.example/v1" },
    header: "x-acme",
  },
  azure_safety: {
    provider: "azure_safety",
    keys: {
      AZURE_CONTENT_SAFETY_KEY: "safety-stored",
      AZURE_CONTENT_SAFETY_ENDPOINT: "https://safety-a.cognitiveservices.azure.com",
    },
    secret: "AZURE_CONTENT_SAFETY_KEY",
    secretOptional: false,
    endpoint: {
      field: "AZURE_CONTENT_SAFETY_ENDPOINT",
      next: "https://safety-b.cognitiveservices.azure.com",
    },
    header: "x-acme",
  },
  elevenlabs: {
    provider: "elevenlabs",
    keys: { ELEVENLABS_API_KEY: "el-stored", ELEVENLABS_BASE_URL: "https://api.elevenlabs.io" },
    secret: "ELEVENLABS_API_KEY",
    secretOptional: false,
    endpoint: { field: "ELEVENLABS_BASE_URL", next: "https://api.eu.residency.elevenlabs.io" },
    header: "x-acme",
  },
  bedrock: {
    provider: "bedrock",
    keys: {
      AWS_ACCESS_KEY_ID: "AKIASTORED",
      AWS_SECRET_ACCESS_KEY: "aws-secret-stored",
      AWS_REGION_NAME: "eu-central-1",
    },
    secret: "AWS_SECRET_ACCESS_KEY",
    secretOptional: false,
    header: "x-acme",
  },
  vertex_ai: {
    provider: "vertex_ai",
    keys: {
      GOOGLE_APPLICATION_CREDENTIALS: SERVICE_ACCOUNT("stored"),
      VERTEXAI_PROJECT: "acme",
      VERTEXAI_LOCATION: "europe-west4",
    },
    secret: "GOOGLE_APPLICATION_CREDENTIALS",
    typed: SERVICE_ACCOUNT("typed"),
    secretOptional: false,
    endpoint: { field: "VERTEXAI_LOCATION", next: "us-central1" },
    header: "x-acme",
  },
  gemini: {
    provider: "gemini",
    keys: { GEMINI_API_KEY: "gem-stored", GEMINI_PROJECT: "acme", GEMINI_LOCATION: "europe-west4" },
    secret: "GEMINI_API_KEY",
    secretOptional: false,
    header: "x-acme",
  },
  google_agent_platform: {
    provider: "google_agent_platform",
    keys: {
      GOOGLE_AGENT_PLATFORM_API_KEY: "gap-stored",
      GOOGLE_AGENT_PLATFORM_PROJECT: "acme",
      GOOGLE_AGENT_PLATFORM_LOCATION: "europe-west4",
    },
    secret: "GOOGLE_AGENT_PLATFORM_API_KEY",
    secretOptional: false,
    header: "x-acme",
  },
  twilio: {
    provider: "twilio",
    keys: {
      TWILIO_ACCOUNT_SID: "AC-stored",
      TWILIO_AUTH_TOKEN: "twilio-stored",
      TWILIO_FROM_NUMBER: "+14155550123",
    },
    secret: "TWILIO_AUTH_TOKEN",
    secretOptional: false,
    header: "x-acme",
  },
  cloudflare: {
    provider: "cloudflare",
    keys: { CLOUDFLARE_ACCOUNT_ID: "cf-account", CLOUDFLARE_API_TOKEN: "cf-stored" },
    secret: "CLOUDFLARE_API_TOKEN",
    secretOptional: false,
    header: "x-acme",
  },
};

/** Signed in through its own device flow, never through these credential fields. */
const NOT_KEYED = new Set(["openai_codex"]);

/** Every other provider holds one API key and nothing else; a new shape fails until it has one. */
function fixtures(): [string, Fixture][] {
  const handled = new Set(Object.values(HAND_FIXTURES).map(({ provider }) => provider));
  const generic = Object.entries(modelProviders)
    .filter(([provider]) => !handled.has(provider) && !NOT_KEYED.has(provider))
    .map(([provider, definition]): [string, Fixture] => {
      const fields = Object.keys(getSchemaShape(definition.keysSchema));
      if (fields.length !== 1 || fields[0] !== definition.apiKey) {
        throw new Error(`Give ${provider} a hand fixture: its keys are ${fields.join(", ")}`);
      }
      const keys = { [definition.apiKey]: `${provider}-stored` };
      return [
        provider,
        { provider, keys, secret: definition.apiKey, secretOptional: false, header: "x-acme" },
      ];
    });
  return [...Object.entries(HAND_FIXTURES), ...generic];
}

const SECRET_STATES = ["typed", "left out", "masked", "cleared", "keys not sent"] as const;
const HEADER_STATES = ["untouched", "masked", "retyped", "added", "renamed", "removed"] as const;
type SecretState = (typeof SECRET_STATES)[number];
type HeaderState = (typeof HEADER_STATES)[number];
type Case = {
  label: string;
  fixture: Fixture;
  secret: SecretState;
  endpointMoved: boolean;
  headers: HeaderState;
  reopen: boolean;
};

function casesFor([label, fixture]: [string, Fixture]): Case[] {
  const secrets: readonly SecretState[] = fixture.secret
    ? SECRET_STATES
    : ["keys not sent", "left out"];
  const moves = fixture.endpoint ? [false, true] : [false];
  return secrets.flatMap((secret) =>
    moves.flatMap((endpointMoved) =>
      // A save that sends no keys cannot move the endpoint.
      secret === "keys not sent" && endpointMoved
        ? []
        : HEADER_STATES.flatMap((headers) =>
            [false, true].map((reopen) => ({
              label,
              fixture,
              secret,
              endpointMoved,
              headers,
              reopen,
            })),
          ),
    ),
  );
}

const STORED_HEADER = "stored-header-secret";
const TYPED_HEADER = "typed-header-secret";

/** The save each case sends, in the shape the drawer (or an old drawer, for "masked") sends it. */
function writeFor(c: Case): Record<string, unknown> {
  const { fixture } = c;
  const header = fixture.header;
  const extraHeaders: Record<HeaderState, Record<string, string>[]> = {
    untouched: [{ key: header }],
    masked: [{ key: header, value: MASKED_KEY_PLACEHOLDER }],
    retyped: [{ key: header, value: TYPED_HEADER }],
    added: [{ key: header }, { key: "x-added", value: TYPED_HEADER }],
    renamed: [{ key: "x-renamed", storedKey: header }],
    removed: [],
  };
  const write: Record<string, unknown> = { extraHeaders: extraHeaders[c.headers] };
  if (c.secret === "keys not sent") return write;

  // Public fields are on screen, so they go in full; a secret goes only when this case types it.
  const keys: Record<string, string> = Object.fromEntries(
    Object.entries(fixture.keys).filter(([key]) => !isSecretCredentialField(key)),
  );
  if (c.endpointMoved && fixture.endpoint) keys[fixture.endpoint.field] = fixture.endpoint.next;
  if (fixture.secret && c.secret === "typed") keys[fixture.secret] = typedValue(fixture);
  if (fixture.secret && c.secret === "masked") keys[fixture.secret] = MASKED_KEY_PLACEHOLDER;
  if (fixture.secret && c.secret === "cleared") write.clearedSecrets = [fixture.secret];
  return { ...write, customKeys: keys };
}

const typedValue = (fixture: Fixture) => fixture.typed ?? `${fixture.secret}-typed`;

/** What the row must hold after the case, or "refused" when the save must change nothing. */
function expectedFor(
  c: Case,
): { customKeys: Record<string, string>; extraHeaders: Header[] } | "refused-move" | "refused" {
  const { fixture } = c;
  const secretKept =
    fixture.secret !== undefined && ["left out", "masked", "keys not sent"].includes(c.secret);
  const otherSecretsKept = Object.keys(fixture.keys).some(
    (key) => isSecretCredentialField(key) && key !== fixture.secret,
  );
  const headerKept = ["untouched", "masked", "added", "renamed"].includes(c.headers);
  if (c.endpointMoved && (secretKept || otherSecretsKept || headerKept)) return "refused-move";
  if (c.secret === "cleared" && !fixture.secretOptional) return "refused";

  const customKeys = { ...fixture.keys };
  if (c.endpointMoved && fixture.endpoint)
    customKeys[fixture.endpoint.field] = fixture.endpoint.next;
  if (fixture.secret && c.secret === "typed") customKeys[fixture.secret] = typedValue(fixture);
  if (fixture.secret && c.secret === "cleared") delete customKeys[fixture.secret];

  const header = fixture.header;
  const extraHeaders: Record<HeaderState, Header[]> = {
    untouched: [{ key: header, value: STORED_HEADER }],
    masked: [{ key: header, value: STORED_HEADER }],
    retyped: [{ key: header, value: TYPED_HEADER }],
    added: [
      { key: header, value: STORED_HEADER },
      { key: "x-added", value: TYPED_HEADER },
    ],
    renamed: [{ key: "x-renamed", value: STORED_HEADER }],
    removed: [],
  };
  return { customKeys, extraHeaders: extraHeaders[c.headers] };
}

const REFUSALS = {
  "refused-move": "model_provider_key_required_for_new_endpoint",
  refused: expect.any(String),
};
const refusalOf = (error: unknown) => {
  if (error === undefined) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "unclassified";
};

const alwaysPermitAuthz = createTestAuthzApi(async () => ({
  permitted: true,
  organizationRole: null,
}));
const credentialPolicy = ModelProviderKeysService.create();

describe.skipIf(!DB_URL)("provider secrets on every save shape (real Postgres)", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const repository = PrismaModelProviderRepository.create(
    prisma,
    new IdentityModelProviderCredentialCodec(),
  );
  const commandWith = (catalog: TestModelProviderCatalog) =>
    ModelProviderCommandService.create({
      privateEndpoints: { bindingsForOrganization: async () => [] },
      repository,
      scopes: ModelProviderScopeService.create({
        projects: createPrismaProjects(prisma),
        organizations: {
          getBillingProfile: async (input: { organizationId: string }) => ({
            id: input.organizationId,
          }),
        } as never,
      }),
      writeAuthorization: ModelProviderWriteAuthorizationService.create(
        ModelProviderAuthorizationService.create(alwaysPermitAuthz),
      ),
      credentialPolicy,
      catalog,
      connectionRateLimiter: noopConnectionRateLimiter,
      onboardingDefaults: noopOnboardingDefaults,
      ids: idService,
      defaults: {} as never,
      ...lineageCollaborators,
    } as never);
  const command = commandWith(new TestModelProviderCatalog());
  // A deprecated provider can no longer be added, but the rows it already has are still edited.
  const seeding = commandWith(new SeedingCatalog());

  const ns = testNamespace("mp-secrets");
  let fixture: TenancyFixture;
  let sequence = 0;

  const save = (provider: string, input: Record<string, unknown>, via = command) =>
    via.upsert({
      projectId: fixture.projectId,
      actorId: fixture.adminUserId,
      provider,
      enabled: true,
      scopes: [{ scopeType: "PROJECT", scopeId: fixture.projectId }],
      ...input,
    } as never);

  const read = async (id: string): Promise<{ customKeys: unknown; extraHeaders: Header[] }> => {
    const row: ModelProvider = await repository.getById({
      id,
      organizationId: fixture.organizationId,
    });
    return { customKeys: row.customKeys, extraHeaders: row.extraHeaders };
  };

  beforeAll(async () => {
    fixture = await createTenancyFixture(prisma, ns);
  });

  afterAll(async () => {
    await cleanupTenancyFixture(prisma, fixture);
    await prisma.$disconnect();
  });

  const all = fixtures();
  it("covers every keyed provider in the registry", () => {
    const covered = new Set(all.map(([, each]) => each.provider));
    const keyed = Object.keys(modelProviders).filter((provider) => !NOT_KEYED.has(provider));
    expect([...covered].toSorted()).toEqual(keyed.toSorted());
  });

  it("treats every endpoint field as public, so a move is always seen", () => {
    const endpointFields = Object.values(modelProviders).flatMap((definition) =>
      Object.keys(getSchemaShape(definition.keysSchema)).filter((key) =>
        /_(BASE_URL|ENDPOINT)$/.test(key),
      ),
    );
    expect(endpointFields.filter(isSecretCredentialField)).toEqual([]);
  });

  describe("given an Azure provider on its direct endpoint", () => {
    const direct = {
      customKeys: {
        AZURE_OPENAI_API_KEY: "az-stored",
        AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
      },
      extraHeaders: [],
    };
    const gateway = { AZURE_API_GATEWAY_BASE_URL: "https://gw.acme.example/openai" };

    /** @scenario Switching Azure to its API gateway removes the direct key and endpoint */
    it("switches to the gateway when the save removes the direct key by name", async () => {
      const created = await save("azure", { name: "azure switch 1", ...direct });

      await save("azure", {
        id: created.id,
        customKeys: gateway,
        clearedSecrets: ["AZURE_OPENAI_API_KEY"],
        extraHeaders: [{ key: "api-key", value: "gw-typed" }],
      });

      expect(await read(created.id)).toEqual({
        customKeys: gateway,
        extraHeaders: [{ key: "api-key", value: "gw-typed" }],
      });
    });

    /** @scenario Switching Azure to its API gateway removes the direct key and endpoint */
    it("refuses a switch that would carry the direct key to the gateway", async () => {
      const created = await save("azure", { name: "azure switch 2", ...direct });
      const before = await read(created.id);

      await expect(
        save("azure", { id: created.id, customKeys: gateway, extraHeaders: [] }),
      ).rejects.toMatchObject({ code: "model_provider_key_required_for_new_endpoint" });
      expect(await read(created.id)).toEqual(before);
    });
  });

  describe("given a stored header", () => {
    /** @scenario A header sent without a value must name a stored header */
    it("refuses a valueless header that names no stored one", async () => {
      const created = await save("custom", {
        name: "custom header 1",
        customKeys: { CUSTOM_BASE_URL: "https://vllm.acme.example/v1" },
        extraHeaders: [{ key: "x-acme", value: "stored" }],
      });
      const before = await read(created.id);

      await expect(
        save("custom", { id: created.id, extraHeaders: [{ key: "x-other" }] }),
      ).rejects.toMatchObject({ code: "model_provider_header_value_required" });
      expect(await read(created.id)).toEqual(before);
    });

    /** @scenario A save from the previous release's drawer keeps every masked secret */
    it("keeps the value of a header the previous drawer renamed with the mask", async () => {
      const created = await save("custom", {
        name: "custom header 2",
        customKeys: { CUSTOM_BASE_URL: "https://vllm.acme.example/v1" },
        extraHeaders: [{ key: "x-old", value: "stored" }],
      });

      await save("custom", {
        id: created.id,
        extraHeaders: [{ key: "x-new", value: MASKED_KEY_PLACEHOLDER }],
      });

      expect((await read(created.id)).extraHeaders).toEqual([{ key: "x-new", value: "stored" }]);
    });

    /** @scenario A header sent without a value must name a stored header */
    it("refuses a masked header whose stored position another sent header claims", async () => {
      const created = await save("custom", {
        name: "custom header 3",
        customKeys: { CUSTOM_BASE_URL: "https://vllm.acme.example/v1" },
        extraHeaders: [{ key: "x-old", value: "stored" }],
      });
      const before = await read(created.id);

      await expect(
        save("custom", {
          id: created.id,
          extraHeaders: [
            { key: "x-new", value: MASKED_KEY_PLACEHOLDER },
            { key: "x-old", value: "typed" },
          ],
        }),
      ).rejects.toMatchObject({ code: "model_provider_header_value_required" });
      expect(await read(created.id)).toEqual(before);
    });
  });

  describe("given stored credentials that cannot be read", () => {
    const unreadable = async (provider: string, customKeys: Record<string, string>) => {
      sequence += 1;
      const created = await save(provider, {
        name: `${provider} unreadable ${sequence}`,
        customKeys,
      });
      await prisma.modelProvider.update({ where: { id: created.id }, data: { customKeys: 7 } });
      return created.id;
    };
    const storedColumn = async (id: string) =>
      (await prisma.modelProvider.findUnique({ where: { id }, select: { customKeys: true } }))
        ?.customKeys;

    /** @scenario Removing a stored secret is an explicit action */
    it("refuses a removal that would replace them with nothing", async () => {
      const id = await unreadable("azure", {
        AZURE_OPENAI_API_KEY: "az-stored",
        AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
      });

      await expect(
        save("azure", { id, clearedSecrets: ["AZURE_OPENAI_API_KEY"] }),
      ).rejects.toMatchObject({ code: "model_provider_credentials_unreadable" });
      expect(await storedColumn(id)).toBe(7);
    });

    /** @scenario Saving with nothing typed keeps every stored secret */
    it("refuses a replacement whose only value no provider field takes", async () => {
      const id = await unreadable("custom", {
        CUSTOM_API_KEY: "custom-stored",
        CUSTOM_BASE_URL: "https://vllm.acme.example/v1",
      });

      await expect(
        save("custom", { id, customKeys: { UNRECOGNIZED: "replacement" } }),
      ).rejects.toMatchObject({ code: "model_provider_credentials_unreadable" });
      expect(await storedColumn(id)).toBe(7);
    });
  });

  describe.each(all)("given a stored %s provider", (label, fixtureFor) => {
    const cases = casesFor([label, fixtureFor]);
    /**
     * @scenario Every provider keeps its secrets through every save shape
     * @scenario A save from the previous release's drawer keeps every masked secret
     * @scenario Moving the endpoint keeps no stored secret that was not typed again
     * @scenario Changing a Vertex AI location or project asks for the key again
     * @scenario Moving the Azure Safety endpoint asks for the subscription key again
     * @scenario Moving a provider to another endpoint does not carry its stored secret along
     */
    it.each(cases.map((c) => [caseName(c), c] as const))("when %s", async (_name, c) => {
      sequence += 1;
      const name = `${label} ${sequence}`;
      const created = await save(
        c.fixture.provider,
        {
          name,
          customKeys: c.fixture.keys,
          extraHeaders: [{ key: c.fixture.header, value: STORED_HEADER }],
        },
        seeding,
      );
      const before = await read(created.id);
      const expected = expectedFor(c);

      const error = await save(c.fixture.provider, { id: created.id, name, ...writeFor(c) }).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      const after = await read(created.id);
      expect({ refusal: refusalOf(error), row: after }).toEqual(
        typeof expected === "string"
          ? { refusal: REFUSALS[expected], row: before }
          : { refusal: undefined, row: expected },
      );
      if (typeof expected === "string" || !c.reopen) return;

      // Reopen and save, once as the previous release's drawer (all masked), once as this one.
      const stored = await repository.getById({
        id: created.id,
        organizationId: fixture.organizationId,
      });
      await save(c.fixture.provider, {
        id: created.id,
        name,
        customKeys: credentialPolicy.toMaskedKeys(stored.customKeys),
        extraHeaders: credentialPolicy.maskHeaders(stored.extraHeaders),
      });
      expect(await read(created.id)).toEqual(after);
      await save(c.fixture.provider, {
        id: created.id,
        name,
        extraHeaders: stored.extraHeaders.map(({ key }) => ({ key })),
      });
      expect(await read(created.id)).toEqual(after);
    });
  });
});

class SeedingCatalog extends TestModelProviderCatalog {
  override pickProviderDeprecation(): null {
    return null;
  }
}

function caseName(c: Case): string {
  const endpoint = c.endpointMoved ? "endpoint moved" : "endpoint kept";
  const reopen = c.reopen ? ", then reopened and saved" : "";
  return `secret ${c.secret}, ${endpoint}, headers ${c.headers}${reopen}`;
}
