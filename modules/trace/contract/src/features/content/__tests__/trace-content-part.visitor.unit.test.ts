/**
 * @vitest-environment node
 * Provider media shapes (Anthropic `source`, Gemini `inline_data`) normalize to AG-UI form.
 */

import { describe, expect, it } from "vitest";

import { visitContentPart } from "../trace-content-part.dispatcher.ts";

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAE=";

/** The media part the decoder resolves, or a tag naming the branch it took. */
function decode(part: unknown) {
  return visitContentPart<unknown>(part, {
    text: (text) => ({ branch: "text", text }),
    media: (p) => ({ branch: "media", ...p }),
    binary: (p) => ({ branch: "binary", ...p }),
    toolCall: () => ({ branch: "toolCall" }),
    toolResult: () => ({ branch: "toolResult" }),
    unknown: () => ({ branch: "unknown" }),
  });
}

describe("visitContentPart", () => {
  describe("given an Anthropic image block", () => {
    /** @scenario An Anthropic image block carries its bytes in a base64 source */
    it("reads the bytes out of its base64 source", () => {
      expect(
        decode({
          type: "image",
          source: { type: "base64", media_type: "image/png", data: PNG_B64 },
        }),
      ).toEqual({
        branch: "media",
        type: "image",
        source: { type: "data", value: PNG_B64, mimeType: "image/png" },
      });
    });

    /** @scenario An Anthropic image block pointing at a hosted URL keeps that URL */
    it("keeps a hosted URL as the source", () => {
      expect(
        decode({
          type: "image",
          source: { type: "url", url: "https://cdn.example/i.png" },
        }),
      ).toEqual({
        branch: "media",
        type: "image",
        source: { type: "url", value: "https://cdn.example/i.png" },
      });
    });
  });

  describe("given an Anthropic document block", () => {
    /** @scenario An Anthropic document block carries its bytes in a base64 source */
    it("reads the bytes out of its base64 source", () => {
      expect(
        decode({
          type: "document",
          source: {
            type: "base64",
            media_type: "application/pdf",
            data: PNG_B64,
          },
        }),
      ).toEqual({
        branch: "media",
        type: "document",
        source: {
          type: "data",
          value: PNG_B64,
          mimeType: "application/pdf",
        },
      });
    });
  });

  describe("given a Gemini inline-data part", () => {
    /** @scenario A Gemini inline-data part carries its bytes with no part type at all */
    it("recognises it by its carrier, with no part type present", () => {
      expect(
        decode({
          inline_data: { mime_type: "application/pdf", data: PNG_B64 },
        }),
      ).toEqual({
        branch: "media",
        type: "document",
        source: {
          type: "data",
          value: PNG_B64,
          mimeType: "application/pdf",
        },
      });
    });

    /** @scenario A Gemini inline-data part carries its bytes with no part type at all */
    it("reads the JavaScript SDK spelling identically", () => {
      expect(decode({ inlineData: { mimeType: "application/pdf", data: PNG_B64 } })).toEqual(
        decode({
          inline_data: { mime_type: "application/pdf", data: PNG_B64 },
        }),
      );
    });

    /** @scenario The media type of a Gemini inline-data part decides how it renders */
    it.each([
      { mimeType: "image/png", expected: "image" },
      { mimeType: "audio/wav", expected: "audio" },
      { mimeType: "video/mp4", expected: "video" },
      { mimeType: "text/plain", expected: "document" },
    ])("resolves $mimeType to a $expected part", ({ mimeType, expected }) => {
      expect(decode({ inline_data: { mime_type: mimeType, data: PNG_B64 } })).toMatchObject({
        type: expected,
      });
    });

    it("leaves a provider-hosted file_data part alone, since it carries no bytes", () => {
      expect(
        decode({
          file_data: {
            file_uri: "gs://bucket/report.pdf",
            mime_type: "application/pdf",
          },
        }),
      ).toEqual({ branch: "unknown" });
    });
  });

  describe("given an OpenTelemetry GenAI blob part", () => {
    /** @scenario A GenAI blob part carries its bytes in its content */
    it("reads the bytes out of its content, with the media type deciding the kind", () => {
      expect(
        decode({
          type: "blob",
          modality: "image",
          mime_type: "application/pdf",
          content: PNG_B64,
        }),
      ).toEqual({
        branch: "media",
        type: "document",
        source: { type: "data", value: PNG_B64, mimeType: "application/pdf" },
      });
    });

    /** @scenario A GenAI blob part carries its bytes in its content */
    it.each([
      { mimeType: "image/png", modality: "image", expected: "image" },
      { mimeType: "audio/wav", modality: "audio", expected: "audio" },
    ])("resolves $mimeType to a $expected part", ({ mimeType, modality, expected }) => {
      expect(
        decode({ type: "blob", modality, mime_type: mimeType, content: PNG_B64 }),
      ).toMatchObject({ branch: "media", type: expected });
    });
  });

  describe("given a GenAI blob part whose content is a data URL", () => {
    /** @scenario A GenAI blob part whose content is a data URL carries the bytes inside it */
    it("reads the base64 after the comma", () => {
      expect(
        decode({
          type: "blob",
          modality: "image",
          mime_type: "image/png",
          content: `data:image/png;base64,${PNG_B64}`,
        }),
      ).toEqual({
        branch: "media",
        type: "image",
        source: { type: "data", value: PNG_B64, mimeType: "image/png" },
      });
    });

    /** @scenario A GenAI blob part whose content is a data URL carries the bytes inside it */
    it("takes the media type from the data URL when the part names none", () => {
      expect(
        decode({
          type: "blob",
          modality: "image",
          mime_type: null,
          content: `data:application/pdf;base64,${PNG_B64}`,
        }),
      ).toEqual({
        branch: "media",
        type: "document",
        source: { type: "data", value: PNG_B64, mimeType: "application/pdf" },
      });
    });

    /** @scenario A GenAI blob part whose content is a data URL carries the bytes inside it */
    it("keeps the part's own media type when the data URL names another", () => {
      expect(
        decode({
          type: "blob",
          modality: "image",
          mime_type: "image/webp",
          content: `data:image/png;base64,${PNG_B64}`,
        }),
      ).toMatchObject({ source: { type: "data", value: PNG_B64, mimeType: "image/webp" } });
    });

    /** @scenario A GenAI blob part whose content is a data URL carries the bytes inside it */
    it.each(["TODO", "abc123", "Invoice 42", "by he"])(
      "does not read the plain text %s of a text file as media",
      (text) => {
        expect(
          decode({ type: "blob", modality: "image", mime_type: "text/plain", content: text }),
        ).toEqual({
          branch: "unknown",
        });
      },
    );

    /** @scenario A GenAI blob part whose content is a data URL carries the bytes inside it */
    it("reads a text file sent as base64, wrapped or not", () => {
      const base64 = btoa("a,b\n1,2\n");
      expect(
        decode({ type: "blob", modality: "image", mime_type: "text/csv", content: `${base64}\n` }),
      ).toMatchObject({ branch: "media", source: { value: base64, mimeType: "text/csv" } });
    });

    /** @scenario A GenAI blob part whose content is a data URL carries the bytes inside it */
    it("reads a long text file in another encoding as base64", () => {
      const latin1 = btoa("name,city\n" + "Ren\xe9,Mont\xe9al\n".repeat(30));
      expect(
        decode({ type: "blob", modality: "image", mime_type: "text/csv", content: latin1 }),
      ).toMatchObject({ branch: "media", source: { value: latin1, mimeType: "text/csv" } });
    });

    /** @scenario A GenAI blob part whose content is a data URL carries the bytes inside it */
    it("does not read a text file's plain text as media", () => {
      expect(
        decode({
          type: "blob",
          modality: "image",
          mime_type: "text/plain",
          content: "Invoice 42: total due 18.00",
        }),
      ).toEqual({ branch: "unknown" });
    });
  });

  describe("given an OpenTelemetry GenAI uri part with a space in it", () => {
    /** @scenario A GenAI uri part keeps its hosted URL */
    it("keeps the URL exactly as sent", () => {
      expect(
        decode({
          type: "uri",
          modality: "image",
          mime_type: "image/png",
          uri: "https://cdn.example/a b.png",
        }),
      ).toMatchObject({ source: { type: "url", value: "https://cdn.example/a b.png" } });
    });
  });

  describe("given a GenAI blob part with no media type", () => {
    /** @scenario A GenAI blob part carries its bytes in its content */
    it("still reads image base64 as media", () => {
      expect(
        decode({ type: "blob", modality: "image", mime_type: null, content: PNG_B64 }),
      ).toMatchObject({
        branch: "media",
        type: "image",
        source: { type: "data", value: PNG_B64 },
      });
    });
  });

  describe("given an OpenTelemetry GenAI uri part", () => {
    /** @scenario A GenAI uri part keeps its hosted URL */
    it("keeps the hosted URL as the source", () => {
      expect(
        decode({
          type: "uri",
          modality: "image",
          mime_type: "image/png",
          uri: "https://cdn.example/i.png",
        }),
      ).toEqual({
        branch: "media",
        type: "image",
        source: { type: "url", value: "https://cdn.example/i.png", mimeType: "image/png" },
      });
    });
  });

  describe("given a data URL that carries a file name parameter", () => {
    describe("when the part is decoded", () => {
      /**
       * A dataset attachment travels as `data:<type>;name=<file>;base64,<bytes>`
       * (specs/experiments-v3/attachment-inputs.feature); the parameter before
       * `;base64` must not hide the payload the span pipeline moves back out.
       */
      it("reads the bare media type and the payload", () => {
        expect(
          decode({
            type: "file",
            file: {
              filename: "quarter.pdf",
              file_data: `data:application/pdf;name=quarter%20one.pdf;base64,${PNG_B64}`,
            },
          }),
        ).toMatchObject({
          branch: "binary",
          mimeType: "application/pdf",
          data: PNG_B64,
          filename: "quarter.pdf",
        });
      });
    });
  });

  describe("given a media part whose source shape is not one we speak", () => {
    it("passes it through rather than inventing an empty payload", () => {
      expect(decode({ type: "image", source: { type: "container", id: "abc" } })).toEqual({
        branch: "unknown",
      });
    });
  });
});
