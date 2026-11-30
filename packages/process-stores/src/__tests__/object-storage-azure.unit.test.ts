import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";

import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AzureBackendMisconfiguredError,
  resolveAzureCredentials,
} from "../object-storage-azure-credentials.ts";
import { azureBackend } from "../object-storage-azure.ts";
import { StoredObjectNotFoundError } from "../object-storage-backend.ts";

const clock = { now: () => Temporal.Instant.from("2026-09-24T12:00:00Z") };
const at = { projectId: "project-1", key: "project-1/object-1" };
const accountKey = Buffer.from("an account key of some length").toString("base64");

interface Received {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

async function* text(value: string): AsyncGenerator<Uint8Array> {
  yield Buffer.from(value);
}

function azureError(code: string): string {
  return `<?xml version="1.0" encoding="utf-8"?><Error><Code>${code}</Code></Error>`;
}

describe("given object storage on Azure Blob with an account key", () => {
  let server: Server;
  let received: Received[];
  let status: number;
  let errorCode: string | undefined;
  let endpoint: string;

  beforeEach(async () => {
    received = [];
    status = 201;
    errorCode = undefined;
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push({
          method: request.method,
          url: request.url,
          headers: request.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        response.statusCode = status;
        if (errorCode === undefined) return void response.end();
        response.setHeader("x-ms-error-code", errorCode);
        response.end(request.method === "HEAD" ? undefined : azureError(errorCode));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    endpoint = `http://127.0.0.1:${address.port}/devstoreaccount1`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const backend = (input: { idleMs?: number } = {}) =>
    azureBackend({
      credentials: resolveAzureCredentials({
        accountName: "devstoreaccount1",
        accountKey,
        container: "objects",
        endpoint,
      }),
      clock,
      ...input,
    });

  describe("when a module writes a body", () => {
    /** @scenario "An Azure-routed project's dataset chunks resolve to the Azure adapter" */
    it("puts one block blob with its length, type and a shared-key signature", async () => {
      const written = await backend().write(at, text("hello"), {
        byteLength: 5,
        contentType: "text/plain",
      });

      expect(written.sha256).toBe(createHash("sha256").update("hello").digest("hex"));
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        method: "PUT",
        url: `/devstoreaccount1/objects/${at.key}`,
        body: "hello",
        headers: {
          "content-length": "5",
          "content-type": "text/plain",
          "x-ms-blob-type": "BlockBlob",
          "x-ms-date": "Thu, 24 Sep 2026 12:00:00 GMT",
          "x-ms-version": "2021-12-02",
        },
      });
      expect(received[0]?.headers.authorization).toMatch(/^SharedKey devstoreaccount1:.+=$/);
    });
  });

  describe("when Azure stops answering a write", () => {
    it("cuts the call once its socket idles, instead of holding the body forever", async () => {
      server.removeAllListeners("request");
      server.on("request", () => {});

      await expect(
        backend({ idleMs: 50 }).write(at, text("hello"), {
          byteLength: 5,
          contentType: "text/plain",
        }),
      ).rejects.toThrow("Azure Blob PUT idled for 50 ms");
    });
  });

  describe("when the object is absent", () => {
    /** @scenario "An Azure-routed project's dataset chunks resolve to the Azure adapter" */
    it("refuses the read with StoredObjectNotFoundError", async () => {
      status = 404;

      await expect(backend().read(at)).rejects.toBeInstanceOf(StoredObjectNotFoundError);
    });
  });

  describe("when a module asks whether an object exists", () => {
    /** @scenario "Azure and filesystem existence checks read no body" */
    it("sends one HEAD for the blob and answers true for a held one", async () => {
      status = 200;

      await expect(backend().exists(at)).resolves.toBe(true);
      expect(received).toMatchObject([
        { method: "HEAD", url: `/devstoreaccount1/objects/${at.key}` },
      ]);
    });

    /** @scenario "Azure and filesystem existence checks read no body" */
    it("answers false for a blob the container does not hold", async () => {
      status = 404;

      await expect(backend().exists(at)).resolves.toBe(false);
    });

    /** @scenario "Azure and filesystem existence checks read no body" */
    it("fails on a refusal instead of answering false", async () => {
      status = 403;
      errorCode = "AuthorizationPermissionMismatch";

      await expect(backend().exists(at)).rejects.toMatchObject({
        code: "storage_permission_denied",
      });
    });
  });

  describe("when Azure refuses the account key", () => {
    /** @scenario "An Azure refusal of the credentials says to check them, not to grant a role" */
    it("refuses every operation as credentials refused, never as a missing role", async () => {
      status = 403;
      errorCode = "AuthenticationFailed";
      const operations = [
        () => backend().write(at, text("hello"), { byteLength: 5, contentType: "text/plain" }),
        () => backend().read(at),
        () => backend().exists(at),
        () => backend().remove(at),
        () => backend().probe(),
      ];

      for (const operation of operations) {
        const refusal = await operation().then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(refusal).toMatchObject({ code: "storage_credentials_refused", fault: "platform" });
        expect(String((refusal as Error).message)).not.toContain(accountKey);
        const tips = (refusal as { tips: readonly string[] }).tips.join("\n");
        expect(tips).toContain("AZURE_BLOB_ACCOUNT_NAME");
        expect(tips).toContain("AZURE_BLOB_ACCOUNT_KEY");
        expect(tips).not.toContain("Storage Blob Data Contributor");
      }
    });
  });

  describe("when Azure answers a server fault or asks to slow down", () => {
    /** @scenario "A store that answers 5xx is a retryable storage_unavailable refusal" */
    it("refuses every operation as storage_unavailable, retryable with status 503", async () => {
      const operations = {
        write: () =>
          backend().write(at, text("hello"), { byteLength: 5, contentType: "text/plain" }),
        read: () => backend().read(at),
        exists: () => backend().exists(at),
        remove: () => backend().remove(at),
        probe: () => backend().probe(),
      };
      const answers = [
        { status: 500, code: "InternalError" },
        { status: 503, code: "ServerBusy" },
        { status: 429, code: undefined },
      ];

      for (const answer of answers) {
        status = answer.status;
        errorCode = answer.code;
        for (const [name, operation] of Object.entries(operations)) {
          const refusal = await operation().then(
            () => `${name} resolved`,
            (error: unknown) => error,
          );
          expect(refusal, `${name} on ${answer.status}`).toMatchObject({
            code: "storage_unavailable",
            retryable: true,
            httpStatus: 503,
            fault: "platform",
          });
        }
      }
    });

    it("keeps a 501, which no retry changes, out of storage_unavailable", async () => {
      status = 501;
      errorCode = "NotImplemented";

      const refusal = await backend()
        .read(at)
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(Error);
      expect(refusal).not.toMatchObject({ code: "storage_unavailable" });
    });
  });

  describe("when Azure refuses the identity's data access", () => {
    /** @scenario "An Azure refusal for missing data permissions names the role to grant" */
    it("refuses as permission denied for a mismatch or an authorization failure", async () => {
      status = 403;
      for (const code of ["AuthorizationPermissionMismatch", "AuthorizationFailure"]) {
        errorCode = code;

        await expect(backend().read(at)).rejects.toMatchObject({
          code: "storage_permission_denied",
          fault: "platform",
          tips: expect.arrayContaining([expect.stringContaining("Storage Blob Data Contributor")]),
        });
      }
    });
  });

  describe("when an upload URL is signed", () => {
    /** @scenario "An Azure upload URL is a SAS that may only create and write the one blob" */
    it("answers a blob SAS with create and write permission", async () => {
      const signed = await backend().signUpload(at, {
        byteLength: 5,
        contentType: "text/csv",
        expiresAt: Temporal.Instant.from("2026-09-24T12:15:00Z"),
      });

      if (signed.kind !== "direct") throw new Error("Azure signs a direct upload URL.");
      const url = new URL(signed.url);
      expect(url.pathname).toBe(`/devstoreaccount1/objects/${at.key}`);
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        sv: "2021-12-02",
        sr: "b",
        sp: "cw",
        se: "2026-09-24T12:15:00Z",
      });
      expect(url.searchParams.get("sig")).toBeTruthy();
      expect(signed.headers).toEqual({ "content-type": "text/csv", "x-ms-blob-type": "BlockBlob" });
      expect(received).toEqual([]);
    });
  });

  describe("when a download URL is signed", () => {
    /** @scenario "An Azure download URL is a SAS that may only read the one blob" */
    it("answers a blob SAS with read permission only", async () => {
      const url = new URL(
        await backend().signDownload(at, {
          expiresAt: Temporal.Instant.from("2026-09-24T12:15:00Z"),
        }),
      );

      expect(url.pathname).toBe(`/devstoreaccount1/objects/${at.key}`);
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        sv: "2021-12-02",
        sr: "b",
        sp: "r",
        se: "2026-09-24T12:15:00Z",
      });
      expect(url.searchParams.get("sig")).toBeTruthy();
      expect(received).toEqual([]);
    });
  });

  describe("when a key segment holds characters a URL reads as syntax", () => {
    /** @scenario "An Azure key segment is encoded into the blob path" */
    it("requests and signs the blob with each segment encoded", async () => {
      status = 202;
      const odd = { projectId: "project-1", key: "project-1/a b?c#d%e" };
      await backend().remove(odd);
      const url = new URL(
        await backend().signDownload(odd, {
          expiresAt: Temporal.Instant.from("2026-09-24T12:15:00Z"),
        }),
      );

      expect(received.map((request) => request.url)).toEqual([
        "/devstoreaccount1/objects/project-1/a%20b%3Fc%23d%25e",
      ]);
      expect(url.pathname).toBe("/devstoreaccount1/objects/project-1/a%20b%3Fc%23d%25e");
      expect([...url.searchParams.keys()]).not.toContain("c");
    });
  });

  describe("when a key steps outside the container", () => {
    /** @scenario "An object key that leaves its root or container is refused" */
    it("refuses before any request or signature", async () => {
      for (const key of ["project-1/../other/object", "./object", "project-1//object", ""]) {
        const outside = { projectId: "project-1", key };
        await expect(backend().read(outside)).rejects.toThrow(/does not name a blob/);
        await expect(
          backend().signDownload(outside, {
            expiresAt: Temporal.Instant.from("2026-09-24T12:15:00Z"),
          }),
        ).rejects.toThrow(/does not name a blob/);
      }
      expect(received).toEqual([]);
    });
  });
});

describe("given STORED_OBJECTS_BACKEND=azure with an incomplete block", () => {
  /** @scenario "An incomplete Azure block is refused naming every missing variable" */
  it("refuses naming every missing variable at once", () => {
    const refusal = (() => {
      try {
        resolveAzureCredentials({});
      } catch (error) {
        return error;
      }
      return undefined;
    })();

    expect(refusal).toBeInstanceOf(AzureBackendMisconfiguredError);
    expect(refusal).toMatchObject({
      missingVariables: [
        "AZURE_BLOB_ACCOUNT_NAME",
        "AZURE_BLOB_CONTAINER",
        "AZURE_BLOB_ACCOUNT_KEY",
      ],
    });
  });

  it("refuses a token mode over plaintext outside tests", () => {
    expect(() =>
      resolveAzureCredentials({
        authMode: "managedIdentity",
        accountName: "account",
        container: "objects",
        endpoint: "http://storage.example.test",
        authorityHost: "https://login.example.test",
      }),
    ).toThrow(AzureBackendMisconfiguredError);
  });
});
