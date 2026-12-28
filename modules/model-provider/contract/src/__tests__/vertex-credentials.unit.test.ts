import { describe, expect, it } from "vitest";

import { modelProviders } from "../model-provider-registry.ts";

const serviceAccountKey = {
  type: "service_account",
  project_id: "acme-ai",
  private_key_id: "0123456789abcdef",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n",
  client_email: "gateway@acme-ai.iam.gserviceaccount.com",
  client_id: "100000000000000000000",
  token_uri: "https://oauth2.googleapis.com/token",
};

function vertexKeys(credentials: unknown) {
  return {
    GOOGLE_APPLICATION_CREDENTIALS: JSON.stringify(credentials),
    VERTEXAI_PROJECT: "acme-ai",
    VERTEXAI_LOCATION: "us-central1",
  };
}

describe("Vertex AI credential schema", () => {
  /** @scenario "A Vertex AI credential that is not a service account key is refused by name" */
  it("refuses credential JSON of another type, naming the field", () => {
    const { keysSchema } = modelProviders.vertex_ai!;

    for (const type of ["authorized_user", "external_account", "impersonated_service_account"]) {
      const result = keysSchema.safeParse(vertexKeys({ ...serviceAccountKey, type }));

      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(["GOOGLE_APPLICATION_CREDENTIALS"]);
    }
  });

  /** @scenario "A Vertex AI credential that is not a service account key is refused by name" */
  it("refuses a service account key whose token endpoint is not Google's", () => {
    const result = modelProviders.vertex_ai!.keysSchema.safeParse(
      vertexKeys({ ...serviceAccountKey, token_uri: "https://tokens.example.com/token" }),
    );

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["GOOGLE_APPLICATION_CREDENTIALS"]);
  });

  /** @scenario "A Vertex AI credential that is not a service account key is refused by name" */
  it("refuses an OAuth client file even when it claims to be a service account", () => {
    const { keysSchema } = modelProviders.vertex_ai!;

    for (const client of ["installed", "web"]) {
      const result = keysSchema.safeParse(
        vertexKeys({ ...serviceAccountKey, [client]: { client_id: "1" } }),
      );

      expect(result.success).toBe(false);
    }
  });

  /** @scenario "A Vertex AI credential that is not a service account key is refused by name" */
  it("accepts a service account key", () => {
    const { keysSchema } = modelProviders.vertex_ai!;

    expect(keysSchema.validate(vertexKeys(serviceAccountKey))).toBe(true);
    expect(
      keysSchema.validate(
        vertexKeys({
          ...serviceAccountKey,
          token_uri: "https://accounts.google.com/o/oauth2/token",
        }),
      ),
    ).toBe(true);
  });
});
