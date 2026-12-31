import { describe, expect, it } from "vitest";

import { modelProviders } from "../model-provider-registry.ts";

const refusedFields = ({ project, location }: { project: string; location: string }) =>
  modelProviders.vertex_ai.keysSchema
    .safeParse({
      GOOGLE_APPLICATION_CREDENTIALS: JSON.stringify({ type: "service_account" }),
      VERTEXAI_PROJECT: project,
      VERTEXAI_LOCATION: location,
    })
    .error?.issues.map(({ path }) => path[0]);

describe("Vertex AI location and project", () => {
  /** @scenario A Vertex AI location or project has Google Cloud's format */
  it.each(["", "us central1", "us-central1/", "us.central1", "-us", "us-", "US"])(
    "refuses the location %j by name",
    (location) => {
      expect(refusedFields({ project: "acme-ai", location })).toEqual(["VERTEXAI_LOCATION"]);
    },
  );

  /** @scenario A Vertex AI location or project has Google Cloud's format */
  it.each(["", "acme ai", "acme/ai", "-acme"])("refuses the project %j by name", (project) => {
    expect(refusedFields({ project, location: "us-central1" })).toEqual(["VERTEXAI_PROJECT"]);
  });

  /** @scenario A Vertex AI location or project has Google Cloud's format */
  it.each([
    "global",
    "us",
    "eu",
    "us-central1",
    "us-east5",
    "northamerica-northeast2",
    "southamerica-west1",
    "europe-west12",
    "me-central2",
    "africa-south1",
    "asia-southeast3",
    "australia-southeast2",
    " us-central1 ",
  ])("accepts the location %j", (location) => {
    expect(refusedFields({ project: "acme-ai", location })).toBeUndefined();
  });

  /** @scenario A Vertex AI location or project has Google Cloud's format */
  it.each(["acme-ai", "example.com:acme-ai", "123456789012"])(
    "accepts the project %s",
    (project) => {
      expect(refusedFields({ project, location: "eu" })).toBeUndefined();
    },
  );
});
