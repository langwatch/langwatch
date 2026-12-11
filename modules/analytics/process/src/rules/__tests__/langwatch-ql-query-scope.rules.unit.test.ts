/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { EVERY_CATALOGUE_PERMISSION } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { strictestLangWatchQLProtections } from "../langwatch-ql-query-scope.rules.ts";

describe("strictestLangWatchQLProtections", () => {
  /** @scenario "The query door redacts content to the strictest protection across the readable set" */
  it("offers a category only when every project grants it", () => {
    expect(
      strictestLangWatchQLProtections([
        {
          catalogue: EVERY_CATALOGUE_PERMISSION,
          canSeeCosts: true,
          canSeeCapturedInput: true,
          canSeeCapturedOutput: true,
        },
        {
          catalogue: EVERY_CATALOGUE_PERMISSION,
          canSeeCosts: true,
          canSeeCapturedInput: false,
          canSeeCapturedOutput: null,
        },
      ]),
    ).toEqual({
      catalogue: EVERY_CATALOGUE_PERMISSION,
      canSeeCosts: true,
      canSeeCapturedInput: false,
      canSeeCapturedOutput: false,
    });
  });

  /** @scenario "An aggregate keeps its reader only when every project names the same one" */
  it("keeps the reader every project names", () => {
    const reader = { kind: "apiKey", apiKeyId: "key-1", userId: "usr-ana" } as const;

    const strictest = strictestLangWatchQLProtections([
      { catalogue: EVERY_CATALOGUE_PERMISSION, reader },
      { catalogue: EVERY_CATALOGUE_PERMISSION, reader: { ...reader } },
    ]);

    expect(strictest.reader).toEqual(reader);
  });

  /** @scenario "An aggregate keeps its reader only when every project names the same one" */
  it("reads as no one when the projects name different readers, or one names none", () => {
    const ana = { kind: "member", userId: "usr-ana" } as const;
    const ben = { kind: "member", userId: "usr-ben" } as const;

    const differing = strictestLangWatchQLProtections([
      { catalogue: EVERY_CATALOGUE_PERMISSION, reader: ana },
      { catalogue: EVERY_CATALOGUE_PERMISSION, reader: ben },
    ]);
    const missing = strictestLangWatchQLProtections([
      { catalogue: EVERY_CATALOGUE_PERMISSION, reader: ana },
      { catalogue: EVERY_CATALOGUE_PERMISSION },
    ]);

    expect(differing).not.toHaveProperty("reader");
    expect(missing).not.toHaveProperty("reader");
  });

  it("offers nothing for an empty readable set", () => {
    expect(strictestLangWatchQLProtections([])).toEqual({
      catalogue: { permissions: [] },
      canSeeCosts: false,
      canSeeCapturedInput: false,
      canSeeCapturedOutput: false,
    });
  });
});
