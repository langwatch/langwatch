import { describe, expect, it } from "vitest";

import {
  getStoredObjectStorageScheme,
  mintAzureBlobStoredObjectUri,
  mintFileStoredObjectUri,
  mintS3StoredObjectUri,
  redactStoredObjectStorageUri,
} from "../index.ts";

describe("stored object storage URIs", () => {
  /** @scenario "Minted URI is content-addressed under projectId and sha256" */
  it("keeps S3 object paths content-addressed by project and digest", () => {
    expect(
      mintS3StoredObjectUri({
        bucket: "my-bucket",
        projectId: "proj-abc",
        sha256: "deadbeef1234",
      }),
    ).toBe("s3://my-bucket/proj-abc/deadbeef1234");
  });

  /** @scenario "Minted URI is content-addressed under projectId and sha256" */
  it("normalizes local roots without changing the object path", () => {
    expect(
      mintFileStoredObjectUri({
        root: "var/lib/langwatch/objects",
        projectId: "proj-abc",
        sha256: "deadbeef1234",
      }),
    ).toBe("file:///var/lib/langwatch/objects/proj-abc/deadbeef1234");
  });

  /** @scenario "Stored Objects has one portable storage URI owner" */
  it("keeps the Azure account and container in the URI authority", () => {
    expect(
      mintAzureBlobStoredObjectUri({
        accountName: "account",
        container: "stored-objects",
        projectId: "proj-abc",
        sha256: "deadbeef1234",
      }),
    ).toBe("azure-blob://account/stored-objects/proj-abc/deadbeef1234");
  });

  /** @scenario "Stored Objects has one portable storage URI owner" */
  it("recognizes only configured object driver schemes", () => {
    expect(getStoredObjectStorageScheme("s3://my-bucket/proj/sha")).toBe("s3");
    expect(() => getStoredObjectStorageScheme("gs://bucket/object")).toThrow(
      /Unrecognised URI scheme/,
    );
  });

  /** @scenario "Stored Objects has one portable storage URI owner" */
  it("redacts tenant storage destinations", () => {
    expect(redactStoredObjectStorageUri("S3://customer-private/proj-abc/sha256")).toBe(
      "S3://***/proj-abc/sha256",
    );
  });
});
