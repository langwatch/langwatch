import { generate, Ksuid, KSUID_RESOURCES, Node } from "@langwatch/ksuid";
import { describe, expect, it, vi } from "vitest";

import {
  BUILTIN_SECRET_RULES,
  compileSecretPatterns,
  detectSecretsInText,
  isSensitiveAttributeKey,
  overBroadSecretPatternProbe,
  redactSecretsInText,
  SHAPE_ONLY_SECRET_RULE_IDS,
} from "../secrets.ts";

const redact = (text: string, customPatterns?: readonly RegExp[]) =>
  redactSecretsInText({ text, customPatterns });

/**
 * Fixture bodies, assembled into tokens at runtime so no complete
 * credential-shaped literal exists in this file — a literal one trips every
 * secret scanner that reads the repo, GitHub push protection included.
 */
const BODY = "aB3dEf7gHi2jKlMnOpQrStUvWx0123456789xYzAbCdEfGh";
const HEX = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
/**
 * Mirrors MAX_SCAN_LENGTH in the module under test (not exported). Derived
 * rather than inlined at each use, so a budget change moves every boundary
 * case with it instead of leaving them passing while testing nothing near it.
 */
const SCAN_BUDGET = 250_000;

/**
 * PEM armour, assembled at run time. Spelling it out as a literal makes the
 * secret scanners treat this fixture as a real committed private key and blocks
 * the push, the same reason the vendor tokens above are built from parts.
 */
const pemArmour = (edge: "BEGIN" | "END", label: string) =>
  `${"-".repeat(5)}${edge} ${label}${"-".repeat(5)}`;
const pemBlock = (label: string, body: string) =>
  `${pemArmour("BEGIN", label)}\n${body}\n${pemArmour("END", label)}`;

// These scan megabytes, and this limit is wall time, which a busy machine stretches many times.
const LARGE_TEXT = { timeout: 240_000 };

/** Processor time in ms, which other work on the machine does not add to. */
function cpuTime(work: () => void): number {
  const before = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1_000;
}

/** Between 1, in line with the length, and 16 or 32, its square, with room for noise. */
const MOST_TIMES_SLOWER = 8;

/**
 * How many times longer a long text takes than the same amount of text in `shares` short ones.
 * Both sides do equal work, so a slow machine or a pause weighs the same on each. The first round
 * warms up. After that the best of each side counts, and a result over the limit is run again.
 */
function timesSlower({
  textOf,
  length,
  shares = 32,
  customPatterns,
}: {
  textOf: (length: number) => string;
  length: number;
  shares?: number;
  customPatterns?: readonly RegExp[];
}): number {
  const copies = Math.ceil(500_000 / length);
  const timeOf = (text: string, times: number) =>
    cpuTime(() => {
      for (let i = 0; i < times; i++) redact(text, customPatterns);
    });
  const texts = { long: textOf(length), short: textOf(length / shares) };
  let best = { long: Infinity, short: Infinity };
  for (let round = 0; round < 6; round++) {
    const short = timeOf(texts.short, copies * shares);
    const long = timeOf(texts.long, copies);
    // The square of the length shows in one round, and would take minutes to run again.
    if (long / short > shares * 0.75) return long / short;
    if (round === 0) continue;
    best = { long: Math.min(best.long, long), short: Math.min(best.short, short) };
    if (best.long / best.short < MOST_TIMES_SLOWER) break;
  }
  return best.long / best.short;
}

/** One length that a rule reads in one go, and one that is cut into many pieces. */
const LENGTHS = [64_000, 6_000_000];

describe("redactSecretsInText", () => {
  describe("given a built-in provider or cloud key", () => {
    // Provider keys use realistic base64url bodies (`_` and `-`, no inner word
    // boundary): the shape a `[A-Za-z0-9]+\b` rule silently misses.
    const cases: [string, string][] = [
      ["an AWS access key id", "creds AKIAIOSFODNN7EXAMPLE here"],
      ["a GitHub token", `token ghp_${"a".repeat(36)} here`],
      ["an OpenAI project key", "key sk-proj-aB3dEf_gHi-jKlMnOpQrStUvWx0123456789xY here"],
      ["an Anthropic key", "key sk-ant-api03-aB3dEf_gHi-jKlMnOpQrStUvWx0123456789 here"],
      ["a LangWatch key", "key sk-lw-aB3dEf_gHi-jKlMnOpQrStUvWx0123456789 here"],
      ["a Slack token", `xoxb-${"1".repeat(20)} here`],
      ["a Google API key", `AIza${"A".repeat(35)} here`],
      ["a Stripe secret key", `sk_live_${"a".repeat(24)} here`],
      ["a JWT", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456"],
    ];

    for (const [label, input] of cases) {
      it(`redacts ${label}`, () => {
        const { text, redactedCount } = redact(input);
        expect(text).toContain("[SECRET]");
        expect(redactedCount).toBeGreaterThanOrEqual(1);
      });
    }
  });

  describe("given a PEM private key block", () => {
    it("redacts the whole block", () => {
      const input = `key:\n${pemBlock("RSA PRIVATE KEY", "MIIabc\nDEFghi")}\ntail`;
      const { text } = redact(input);
      expect(text).not.toContain("MIIabc");
      expect(text).toContain("[SECRET]");
      expect(text).toContain("tail");
    });
  });

  describe("given a database URL with a password", () => {
    it("redacts only the password and keeps scheme, user, host, and database", () => {
      const { text } = redact("postgres://app:hunter2@db.internal:5432/app");
      expect(text).toBe("postgres://app:[SECRET]@db.internal:5432/app");
    });

    /** @scenario "A connection URL keeps its scheme whatever shape the scheme has" */
    it("keeps every shape of scheme and redacts only the password", () => {
      const cases: [string, string][] = [
        ["redis://default:Ab3xY9zQ@cache-01:6379", "redis://default:[SECRET]@cache-01:6379"],
        [
          "mongodb+srv://admin:p%40ss@cluster0.mongodb.net",
          "mongodb+srv://admin:[SECRET]@cluster0.mongodb.net",
        ],
        [
          "git+ssh://git:token123@github.com/langwatch/langwatch.git",
          "git+ssh://git:[SECRET]@github.com/langwatch/langwatch.git",
        ],
        [
          "jdbc:postgresql://svc:9f8e7d6c@10.0.0.4:5432/app",
          "jdbc:postgresql://svc:[SECRET]@10.0.0.4:5432/app",
        ],
        ["HTTPS://USER:PASS@EXAMPLE.COM", "HTTPS://USER:[SECRET]@EXAMPLE.COM"],
      ];
      for (const [input, expected] of cases) {
        expect(redact(input).text).toBe(expected);
      }
    });

    /** @scenario "Text that only looks like a connection URL is left alone" */
    it("leaves alone a colon-slash-slash with no scheme in front of it", () => {
      for (const input of [
        "://user:password@host",
        "no scheme here: user:password@host",
        "See https://app.langwatch.ai/api/trace/abc123?include=spans",
        "mail someone@example.com and read @langwatch/redaction",
      ]) {
        expect(redact(input).text).toBe(input);
      }
    });
  });

  describe("given a bearer authorization header value", () => {
    it("redacts the token and keeps the Bearer prefix", () => {
      const { text } = redact("Authorization: Bearer abc123token456xyz");
      expect(text).toBe("Authorization: Bearer [SECRET]");
    });
  });

  describe("given ordinary text with no secrets", () => {
    it("leaves it unchanged", () => {
      const input = "The model answered in 42 ms and the user said thanks.";
      const { text, redactedCount } = redact(input);
      expect(text).toBe(input);
      expect(redactedCount).toBe(0);
    });

    it("does not match a short 'sk' substring inside an ordinary word", () => {
      const input = "please ask the desk about the task";
      expect(redact(input).text).toBe(input);
    });
  });

  describe("given an input larger than the scan budget", () => {
    // Returning it untouched was a bypass, not a budget: anything past the
    // limit was a reliable way to carry a live key through ingestion unscanned.
    /** @scenario "A payload past the scan budget is still scanned" */
    it("slices it and still redacts the key inside", () => {
      const input = `AKIAIOSFODNN7EXAMPLE ${"x".repeat(SCAN_BUDGET + 1)}`;
      const { text, redactedCount } = redact(input);
      expect(text).not.toContain("AKIAIOSFODNN7EXAMPLE");
      expect(redactedCount).toBe(1);
      expect(text).toHaveLength(input.length - "AKIAIOSFODNN7EXAMPLE".length + "[SECRET]".length);
    });

    it("finds a key that sits past the first slice boundary", () => {
      const input = `${"x".repeat(SCAN_BUDGET + 10_000)} AKIAIOSFODNN7EXAMPLE tail`;
      const { text, redactedCount } = redact(input);
      expect(text).not.toContain("AKIAIOSFODNN7EXAMPLE");
      expect(redactedCount).toBe(1);
      expect(text.endsWith(" [SECRET] tail")).toBe(true);
    });

    // A boundary landing mid-token would be the same leak the slicing exists
    // to close: neither half matches, so the credential passes through in two
    // readable pieces. Cuts land on whitespace, so walking a key across the
    // boundary region must never produce one.
    /** @scenario "A credential straddling a slice boundary is still redacted" */
    it("never splits a credential across two slices", () => {
      const results = [-40, -20, -1, 0, 1, 20, 40].map((offset) => {
        const filler = "x ".repeat((SCAN_BUDGET + offset) / 2);
        const { text, redactedCount } = redact(`${filler}AKIAIOSFODNN7EXAMPLE tail`);
        return { offset, redactedCount, survived: text.includes("AKIAIOSFO") };
      });
      expect(results.filter((r) => r.survived)).toEqual([]);
      // Exactly one replacement everywhere: a split would give zero, and a
      // double-counted overlap would give two.
      expect(results.filter((r) => r.redactedCount !== 1)).toEqual([]);
    });

    // A PEM block spans newlines by design, so whitespace alone does not keep
    // it whole; an unterminated BEGIN pulls its END into the same slice.
    // A run with no whitespace at all must still terminate and stay bounded:
    // hunting forward forever for a cut point would rebuild the unbounded scan
    // the budget exists to prevent.
    it("stays bounded when the payload carries no whitespace", () => {
      const unbroken = "x".repeat(1_000_000);
      expect(redact(unbroken).text).toBe(unbroken);
    });

    /** @scenario "A PEM block straddling a slice boundary is still redacted" */
    it("keeps a PEM block whole across a boundary", () => {
      const pem = pemBlock("PRIVATE KEY", "MIIEvQIBADANBgkqh\n".repeat(40).trimEnd());
      const input = `${"z ".repeat(SCAN_BUDGET / 2 - 5)}${pem} tail`;
      const { text, redactedCount } = redact(input);
      expect(text).not.toContain("MIIEvQIBADANBgkqh");
      expect(redactedCount).toBe(1);
    });

    // A short text is never cut, so what it becomes there is what a cut must not change.
    const acrossCut = [
      ...["", "RSA ", "EC ", "DSA ", "OPENSSH ", "ENCRYPTED "].map((kind) => ({
        name: `a ${kind}private key`,
        secret: pemBlock(`${kind}PRIVATE KEY`, "MIIEvQIBADANBgkqh\nMIIEvQIBADANBgkqh"),
      })),
      { name: "a PGP key", secret: pemBlock("PGP PRIVATE KEY BLOCK", "lQOYBGQxMIIEvQ\n\n=aB3d") },
      {
        name: "a PuTTY key",
        secret: `PuTTY-User-Key-File-3: ssh-ed25519\nPrivate-Lines: 1\n${BODY}\nPrivate-MAC: ${HEX}\n\n`,
      },
      { name: "a bearer token", secret: `Bearer ${BODY}` },
      { name: "a bearer token on the next line", secret: `Bearer \n ${BODY}` },
      { name: "basic credentials", secret: `Basic ${BODY}` },
      { name: "an authorization scheme", secret: `Authorization: Token ${HEX}` },
      { name: "a labelled password", secret: "password here now: tr0ub4dor-and-3-horses" },
      { name: "a client key", secret: `client-key-data: ${BODY}` },
    ];
    const surroundings = [
      { place: "a text of one line", wrap: (text: string) => text },
      { place: "a JSON text", wrap: (text: string) => JSON.stringify({ content: text }) },
    ];

    /** @scenario "A label and its secret on two sides of a cut are read together" */
    it.each(
      acrossCut.flatMap((value) =>
        surroundings.map((surrounding) => ({ ...value, ...surrounding })),
      ),
    )("masks $name across every cut in $place", ({ secret, wrap }) => {
      const short = redact(wrap(`word ${secret} tail`)).text;
      expect(short).toContain("[SECRET]");
      const breaks = [...secret.matchAll(/\s|-----$/g)].map(({ index }) => index);
      const differing = breaks.flatMap((at) =>
        [-2, 0, 2].filter((offset) => {
          const filler = "word ".repeat(Math.floor((SCAN_BUDGET - at + offset) / 5));
          const { text } = redact(wrap(`${filler}${secret} tail`));
          return text !== short.replace("word ", filler);
        }),
      );
      expect(differing).toEqual([]);
    });

    /** @scenario "A label and its secret on two sides of a cut are read together" */
    it("masks a value that a custom pattern finds by the label beside it", () => {
      const value = "Zq7Lm2Xw9Rt4";
      const custom = compileSecretPatterns([
        String.raw`(?<=customer-key: )\w+`,
        String.raw`\w+(?= is the customer key)`,
      ]);
      const image = "a".repeat(300_000);
      const stored = [`customer-key: ${value}`, `${value} is the customer key`].map(
        (words) =>
          redact(JSON.stringify({ content: `the user sent ${words}`, image }), custom).text,
      );
      expect(stored).toEqual([
        JSON.stringify({ content: "the user sent customer-key: [SECRET]", image }),
        JSON.stringify({ content: "the user sent [SECRET] is the customer key", image }),
      ]);
    });

    it("masks the password of a URL whose scheme is before the cut", () => {
      const filler = "a,".repeat(125_000 + 2_048).slice("https".length);
      const { text } = redact(`${filler}https://svc:tr0ub4dor@db.example.com`);
      expect(text).toBe(`${filler}https://svc:[SECRET]@db.example.com`);
    });

    /** @scenario "A value longer than the text read around a cut is judged whole" */
    it.each([300, 430, 5_000])("masks all of a token of %i keys' length after a cut", (keys) => {
      const token = BODY.repeat(keys);
      const filler = "word ".repeat(SCAN_BUDGET / 5 - 2);
      expect(redact(`${filler}Bearer ${token} tail`).text).toBe(`${filler}Bearer [SECRET] tail`);
    });

    /** @scenario "A value of many megabytes is masked to its last character" */
    it.each([0, 100_000, SCAN_BUDGET - 40])(
      "masks all of a token of 8 MB that starts at %i",
      LARGE_TEXT,
      (at) => {
        const start = "word ".repeat(at / 5);
        const token = BODY.repeat(8_000_000 / BODY.length);
        for (const wrap of surroundings.map((surrounding) => surrounding.wrap)) {
          const { text } = redact(wrap(`${start}Bearer ${token} tail`));
          expect(text === wrap(`${start}Bearer [SECRET] tail`)).toBe(true);
        }
      },
    );

    /** @scenario "A value of many megabytes is masked to its last character" */
    it("masks a long value of a custom pattern up to the next delimiter", LARGE_TEXT, () => {
      const text = JSON.stringify({ key: `acme-${"a1,".repeat(300_000)}`, next: "word" });
      const masked = redact(text, compileSecretPatterns(["acme-.*"])).text;
      expect(masked).toBe(JSON.stringify({ key: "[SECRET]", next: "word" }));
    });

    /** @scenario "A pattern that fails late is not tried again over the whole text" */
    it.each([
      { name: "ends in $", pattern: "user-.*$", textOf: (n: number) => "user-abc ".repeat(n / 9) },
      {
        name: "starts with ^",
        pattern: String.raw`^user-\S+$`,
        textOf: (n: number) => "a".repeat(n),
      },
      {
        name: "looks behind",
        pattern: String.raw`(?<=customer-key: )\S+`,
        textOf: (n: number) => "customer-key: ".repeat(n / 14),
      },
    ])("scans a long log line for a pattern that $name", LARGE_TEXT, ({ pattern, textOf }) => {
      const customPatterns = compileSecretPatterns([pattern]);
      const line = (length: number) => `${textOf(length)}\n`;
      // Within one piece a pattern costs what its author made it cost, so both sides are cut up.
      const slower = timesSlower({
        textOf: line,
        length: 12_000_000,
        shares: 16,
        customPatterns,
      });
      expect(slower).toBeLessThan(MOST_TIMES_SLOWER);
    });

    /** @scenario "A pattern that fails late is not tried again over the whole text" */
    it.each([-1, 0, 1])("scans a line that ends %i characters from a cut in one go", (more) => {
      // The end of the line is all that this pattern fails at, so no piece before it may read it.
      const length = 3 * SCAN_BUDGET + more;
      const text = `${"user-abc ".repeat(length / 9 + 1).slice(0, length - 1)}\n`;
      const customPatterns = compileSecretPatterns(["user-.*$"]);
      expect(cpuTime(() => redact(text, customPatterns))).toBeLessThan(2_000);
    });

    /** @scenario "A text built to stall a built-in rule is scanned in line with its length" */
    it.each([
      "-eyJabcdefghij",
      ".eyJabcdefghij.a",
      `${pemArmour("BEGIN", "PRIVATE KEY")} `,
      `'${pemArmour("BEGIN", "PRIVATE KEY")}`,
      "PuTTY-User-Key-File-3:",
      "PuTTY-User-Key-File-3: words here ",
      "password=",
      "/mb_aaaa",
      "Basic ",
    ])("scans %j over and over in time that grows with the text", LARGE_TEXT, (part) => {
      const textOf = (length: number) => part.repeat(length / part.length);
      for (const length of LENGTHS) {
        expect(timesSlower({ textOf, length })).toBeLessThan(MOST_TIMES_SLOWER);
      }
    });

    /** @scenario "A value longer than the text read around a cut is judged whole" */
    it("keeps a long word that a rule would mask only half of", () => {
      const custom = [/\bacme-[a-z]{8,40}\b/g];
      const words = `acme_key_${HEX.repeat(8)} acme-${"word".repeat(50)} `;
      const masked = [0, 100, 200, 300, 400].filter((shift) => {
        const start = "word ".repeat((SCAN_BUDGET + 15_800 + shift) / 5);
        const text = `${start}${words}${"word ".repeat(1_000)}`;
        return redact(text, custom).text !== text;
      });
      expect(masked).toEqual([]);
    });

    it(
      "scans values that run on past many cuts in time that grows with the text",
      LARGE_TEXT,
      () => {
        const text = "PuTTY-User-Key-File-3: words 'here' ".repeat(500_000);
        const elapsedMs = cpuTime(() => {
          expect(redact(text).text.startsWith("[SECRET]'here'")).toBe(true);
        });
        expect(elapsedMs).toBeLessThan(10_000);
      },
    );

    /** @scenario "A key block of many megabytes is masked" */
    it("masks a closed key block of 10 MB", LARGE_TEXT, () => {
      const { text } = redact(`a ${pemBlock("RSA PRIVATE KEY", `${BODY}\n`.repeat(210_000))} b`);
      expect(text).toBe("a [SECRET] b");
    });

    /** @scenario "A key block of many megabytes is masked" */
    it("masks a key block of 10 MB whose lines are strings of their own", LARGE_TEXT, () => {
      const lines = pemBlock("PRIVATE KEY", `${BODY}\n`.repeat(200_000).trimEnd()).split("\n");
      const { text } = redact(`[${lines.map((line) => `"${line}"`).join(",")}]`);
      expect(text === JSON.stringify(lines.map(() => "[SECRET]"))).toBe(true);
    });

    /** @scenario "A key block that is cut short does not hide the next one" */
    it("masks a whole key block after one that is cut short in another string", () => {
      const filler = "word ".repeat(60_000);
      const whole = pemBlock("PRIVATE KEY", BODY);
      for (const between of ["", filler]) {
        const cut = `${pemArmour("BEGIN", "PRIVATE KEY")} ${BODY}`;
        const { text } = redact(JSON.stringify({ cut, between, whole }));
        expect(JSON.parse(text)).toMatchObject({ between, whole: "[SECRET]" });
      }
    });

    /** @scenario "A key block that is cut short does not hide the next one" */
    it("keeps a long text between the opening line of a key and a key far below it", () => {
      const start = `${pemArmour("BEGIN", "PRIVATE KEY")} ${"word ".repeat(60_000)}`;
      const { text } = redact(`${start}${pemBlock("PRIVATE KEY", BODY)} tail`);
      expect(text === `${start}[SECRET] tail`).toBe(true);
    });

    /** @scenario "Code in a long text stays wherever a cut falls" */
    it.each([
      "const token = generateAccessTokenForUser(user);\n",
      "headers.authorization=buildAuthorizationHeaderFor(request);",
      "password: <your-new-password-goes-here>, ",
      `my_api_token_name mypassword=${BODY.slice(0, 17)} `,
    ])("reads %j the same around a cut as in a short text", (line) => {
      const [expected, repeats] = [redact(line).text, Math.ceil(320_000 / line.length)];
      const wrong = Array.from(line, (_, shift) => "x".repeat(shift)).filter((shift) => {
        const { text } = redact(`${shift} ${line.repeat(repeats)}`);
        return text !== `${shift} ${expected.repeat(repeats)}`;
      });
      expect(wrong).toEqual([]);
    });

    /** @scenario "Code in a long text stays wherever a cut falls" */
    it("keeps a word that a cut splits right before what looks like a key", () => {
      // Without whitespace to end on, the first piece ends here.
      const cut = SCAN_BUDGET + 4_096;
      const filler = "a".repeat(cut - '{"a":"","b":"ta'.length);
      const word = "task-abcdefghijklmnopqrstuvwxyzab";
      const text = JSON.stringify({ a: filler, b: word, c: "a".repeat(9_000) });
      expect(text.startsWith("sk-", cut)).toBe(true);
      expect(redact(text).text === text).toBe(true);
    });

    /** @scenario "Code in a long text stays wherever a cut falls" */
    it("shows a custom pattern the words after a value wherever the cut falls", () => {
      const customPatterns = compileSecretPatterns([String.raw`KEY-\w+\b(?! is public)`]);
      const line = "KEY-abcdefgh is public now ";
      const filler = "word ".repeat(20_000);
      for (let shift = 0; shift < line.length; shift += 1) {
        const lead = `${"word ".repeat(SCAN_BUDGET / 5).slice(shift + 1)} `;
        const kept = `${lead}${line}${filler}`;
        expect({ shift, isKept: redact(kept, customPatterns).text === kept }).toEqual({
          shift,
          isKept: true,
        });
        const secret = kept.replace("public", "secret");
        const masked = secret.replace("KEY-abcdefgh", "[SECRET]");
        expect({ shift, isMasked: redact(secret, customPatterns).text === masked }).toEqual({
          shift,
          isMasked: true,
        });
      }
    });

    /** @scenario "A pattern that fails late is not tried again over the whole text" */
    it("reads little more than the text itself for a custom pattern", () => {
      const customPatterns = compileSecretPatterns([String.raw`user-\S+!`]);
      const text = "a".repeat(600_000);
      const matchAll = vi.spyOn(String.prototype, "matchAll");
      redact(text, customPatterns);
      const read = matchAll.mock.calls.flatMap(([pattern], index) =>
        (pattern as RegExp).source.includes("user-")
          ? [String(matchAll.mock.contexts[index]).length]
          : [],
      );
      matchAll.mockRestore();
      expect(read.length).toBeGreaterThan(2);
      expect(read.reduce((sum, length) => sum + length, 0)).toBeLessThan(1.5 * text.length);
    });

    /** @scenario "A value longer than the text read around a cut is judged whole" */
    it.each([0, 1, 100, 600, 8_000, 16_000])(
      "keeps the text right after a long key that starts %i characters before a cut",
      (before) => {
        const start = SCAN_BUDGET + 4_096 - before;
        const filler = "a".repeat(start - '{"a":"","b":"'.length);
        const key = `sk-${"aB3dEf7gHi".repeat(1_700)}`;
        const c = "a".repeat(9_000);
        const text = JSON.stringify({ a: filler, b: `${key}|city|Paris`, c });
        expect(text.startsWith("sk-", start)).toBe(true);
        const masked = JSON.stringify({ a: filler, b: "[SECRET]|city|Paris", c });
        expect(redact(text).text === masked).toBe(true);
        // Here the text ends its first piece on the space after the label.
        const words = "word ".repeat((SCAN_BUDGET - before) / 5);
        const bearer = `${words}Bearer ${key}|city|Paris ${words}`;
        expect(redact(bearer).text === `${words}Bearer [SECRET]|city|Paris ${words}`).toBe(true);
      },
    );

    /** @scenario "A key block that is cut short does not hide the next one" */
    it("masks the text of a key block that is cut short right before a whole one", () => {
      const cut = `${pemArmour("BEGIN", "PRIVATE KEY")}\n${BODY}\n`;
      const filler = "word ".repeat(60_000);
      const { text } = redact(`${filler}${cut}${pemBlock("PRIVATE KEY", BODY)} tail`);
      expect(text === `${filler}[SECRET] tail`).toBe(true);
    });

    /** @scenario "Every quoted PuTTY key is masked" */
    it.each([0, 60_000])("masks two quoted PuTTY keys with %i words before them", (words) => {
      const [filler, key] = ["word ".repeat(words), `PuTTY-User-Key-File-3: ssh-rsa\n${BODY}`];
      const { text } = redact(JSON.stringify({ filler, first: key, note: "kept", second: key }));
      expect(text).toBe(
        JSON.stringify({ filler, first: "[SECRET]", note: "kept", second: "[SECRET]" }),
      );
    });

    /** @scenario "A value of many megabytes is masked to its last character" */
    it("keeps what follows a very long value in a text without whitespace", () => {
      const value = HEX.repeat(Math.ceil(300_000 / HEX.length));
      for (const end of [",city:Paris", ";city:Paris", "}city:Paris"]) {
        expect(redact(`password=${value}${end}`).text).toBe(`password=[SECRET]${end}`);
      }
    });

    /** @scenario "A pattern without the global flag masks every match in a long text" */
    it("masks every match of a pattern without the global flag", () => {
      const [filler, custom] = ["word ".repeat(60_000), [/ACME-\d+/]];
      const { text, redactedCount } = redact(`ACME-1 ACME-2 ${filler}ACME-3 ${filler}`, custom);
      expect(text).toBe(`[SECRET] [SECRET] ${filler}[SECRET] ${filler}`);
      expect(redactedCount).toBe(3);
      const json = JSON.stringify({ a: "x\nACME-1", filler, b: "ACME-2" });
      expect(redact(json, custom).text).toBe(json.replace(/ACME-\d/g, "[SECRET]"));
      // One slice holds this text although it is longer than the budget.
      const unbroken = ".".repeat(SCAN_BUDGET);
      expect(redact(`ACME-1,ACME-2,${unbroken}`, custom).text).toBe(
        `[SECRET],[SECRET],${unbroken}`,
      );
    });

    /** @scenario "A pattern without the global flag masks every match in a long text" */
    it("masks matches that only one way to read a backslash shows", () => {
      const custom = [/\bACME-\d+/];
      const [short, long] = [100, 60_000].map((words) => {
        const text = String.raw`"hi" ACME-1 ${"word ".repeat(words)}C:\nACME-2`;
        return redact(text, custom).text.replace(/(?:word )+/, "");
      });
      expect(short).toContain("ACME-2");
      expect(long).not.toContain("ACME-");
    });

    it.each([1_000, 5_000, 20_000])("masks a token at a second cut %i characters on", (gap) => {
      const start = `${"word ".repeat(SCAN_BUDGET / 5 - 100)}${"a".repeat(gap)}`;
      const image = "a".repeat(300_000);
      const text = JSON.stringify({ content: `${start} Bearer ${BODY}`, image });
      expect(redact(text).text).toBe(
        JSON.stringify({ content: `${start} Bearer [SECRET]`, image }),
      );
    });

    it("masks a key wherever the cut falls in a text without whitespace", () => {
      const key = `ghp_${"aB3dEf7gHi2j".repeat(3)}`;
      const start = '{"a":"","b":"'.length;
      const survived = [2, 5, 20, 39].filter((at) => {
        const filler = "a".repeat(SCAN_BUDGET + 4_096 - start - at);
        const { text } = redact(`{"a":"${filler}","b":"${key}","c":"${"a".repeat(9_000)}"}`);
        return text.includes(key);
      });
      expect(survived).toEqual([]);
    });

    it("scans many unfinished key blocks in time that grows with the text", LARGE_TEXT, () => {
      const text = "-----BEGIN PRIVATE KEY----- words here ".repeat(50_000);
      const elapsedMs = cpuTime(() => expect(redact(text).text === text).toBe(true));
      expect(elapsedMs).toBeLessThan(6_000);
    });

    it("masks a key block that is longer than a slice", () => {
      const lines = `${BODY}\n`.repeat(12_000);
      for (const block of [
        `PuTTY-User-Key-File-3: ssh-rsa\n${lines}\n`,
        pemBlock("RSA PRIVATE KEY", lines),
      ]) {
        const { text } = redact(`${"word ".repeat(45_000)}${block} tail`);
        expect(text.startsWith("word ".repeat(45_000) + "[SECRET]")).toBe(true);
        expect(text.endsWith("tail")).toBe(true);
        expect(text).not.toContain(BODY);
      }
    });

    it("leaves a text without secrets as it is around a cut", () => {
      const prose = "the bearer of the basic password reset token is a user \n ".repeat(12_000);
      // The window around the cut starts inside a word here, where `sk-` starts no word.
      const words = "ask-x ".repeat(90_000);
      for (const text of [prose, words]) {
        expect(redact(text, compileSecretPatterns(["sk-.*"])).text === text).toBe(true);
      }
    });
  });

  describe("given a modern base64url provider key", () => {
    it("redacts the whole key, not just a leading alphanumeric run", () => {
      // `_` and `-` mid-body, and the body has no inner word boundary: the
      // shape that slipped past the old `sk-(?:proj-)?[A-Za-z0-9]{20,}\b` rule.
      const key = "sk-proj-aB3dEf_gHi-jKlMnOpQrStUvWx0123456789xYaB-cD_eF";
      const { text } = redact(`here is my key ${key} thanks`);
      expect(text).toBe("here is my key [SECRET] thanks");
      expect(text).not.toContain("sk-proj-");
      expect(text).not.toContain("aB3dEf");
    });
  });

  describe("given a greedy custom pattern inside a JSON string", () => {
    it("redacts only the value and leaves the closing quote and JSON intact", () => {
      const custom = compileSecretPatterns(["sk-.*"]);
      const json = '{"api_key":"sk-proj-abc123def456","model":"gpt-5-mini"}';
      const { text, redactedCount } = redact(json, custom);
      expect(text).toBe('{"api_key":"[SECRET]","model":"gpt-5-mini"}');
      expect(redactedCount).toBe(1);
    });
  });

  describe("given a custom pattern", () => {
    it("redacts a company-specific token shape", () => {
      const custom = compileSecretPatterns(["acme_live_[a-z0-9]{8,}"]);
      const { text, redactedCount } = redact("token acme_live_abcd1234 end", custom);
      expect(text).toBe("token [SECRET] end");
      expect(redactedCount).toBe(1);
    });
  });
});

/**
 * Synthetic credentials only. Every value below was invented for this file: the
 * shapes are real, the bodies are not, so a scanner that finds one here has
 * found nothing.
 */
describe("redactSecretsInText, beyond the known-vendor list", () => {
  describe("given a key from a vendor with no built-in rule", () => {
    /** @scenario "A key from a vendor with no built-in rule is redacted on shape alone" */
    it("redacts it and keeps the sentence around it", () => {
      const prompt =
        "I had to kill the other exploring agent, key now: " +
        "zyq_8fK2mQ7pXvL4nR9sT1wZ3yB6cD0eG5hJ2kM4pQ7rS9t";
      const { text, redactedCount } = redact(prompt);

      expect(text).toBe("I had to kill the other exploring agent, key now: [SECRET]");
      expect(redactedCount).toBe(1);
    });

    it("redacts it with no surrounding context at all", () => {
      const { text } = redact("zyq_8fK2mQ7pXvL4nR9sT1wZ3yB6cD0eG5hJ2kM4pQ7rS9t");
      expect(text).toBe("[SECRET]");
    });
  });

  describe("given credentials from widely used developer services", () => {
    const vendorKeys: [string, string][] = [
      ["GitLab", `GITLAB_TOKEN=glpat-${BODY.slice(0, 21)}`],
      ["npm", `npm_${BODY.slice(0, 36)}`],
      ["Docker Hub", `dckr_pat_${BODY.slice(0, 28)}`],
      ["Shopify", `shpat_${HEX}`],
      ["SendGrid", `SG.${BODY.slice(0, 22)}.${BODY.slice(0, 43)}`],
      ["Hugging Face", `hf_${BODY.slice(0, 34)}`],
      ["Groq", `gsk_${BODY.slice(0, 47)}`],
      ["Perplexity", `pplx-${BODY.slice(0, 40)}`],
      ["Replicate", `r8_${BODY.slice(0, 37)}`],
      ["xAI", `xai-${BODY.slice(0, 47)}`],
      ["Notion", `ntn_${BODY.slice(0, 40)}`],
      ["DigitalOcean", `dop_v1_${HEX}${HEX}`],
      ["Figma", `figd_${BODY.slice(0, 36)}`],
      ["Square", `sq0atp-${BODY.slice(0, 22)}`],
      ["Mailgun", `key-${HEX}`],
      ["Resend", `re_${BODY.slice(0, 24)}`],
      ["PostHog", `phx_${BODY.slice(0, 36)}`],
      ["Linear", `lin_api_${BODY.slice(0, 40)}`],
      ["Google OAuth", `ya29.${BODY.slice(0, 28)}`],
      ["Supabase", `sbp_${HEX}${HEX.slice(0, 8)}`],
      ["Telegram", `123456789:AA${BODY.slice(0, 33)}`],
      ["Airtable", `pat${BODY.slice(0, 14)}.${HEX}${HEX}`],
    ];

    /** @scenario "Widely used vendor credentials are redacted" */
    it("redacts every one of them", () => {
      const survived = vendorKeys.filter(([, key]) => redact(key).redactedCount === 0);
      expect(survived.map(([vendor]) => vendor)).toEqual([]);
    });
  });

  describe("given a random key body that happens to hold several separators", () => {
    /** @scenario "An open-weight model id is not mistaken for a key" */
    it.each([
      ["hyphens between long random parts", "acme_Zk3fQ9xLm2Tv-7Rb1Yw8Hd4Ns-6Jc0Pg5Ue-Xa2Bq9"],
      ["short random groups with no word among them", "acme_x7Kq2-Lm9Tv-4Rb1Y-w8Hd4-Ns6Jc-0Pg5U"],
      ["short random groups behind one word", "acme_Prod-x7Kq2-Lm9Tv-4Rb1Y-w8Hd4-Ns6Jc-0Pg5U"],
      ["mixed-case groups behind one letters-only part", "acme_xkqplz-Tv9Qm2-4Rb1Yw-Hd4Ns6"],
      ["single-case groups behind one letters-only part", "acme_xkqplz-TV9QM2-4RB1YW-hd4ns6"],
      ["a standard base64 body", "acme_Nemo-Super-12+B/A12B-Zk3fQ9xLm2Tv7Rb1"],
    ])("still redacts %s", (_label, key) => {
      const { text } = redactSecretsInText({ text: `token ${key} sent` });
      expect(text).toBe("token [SECRET] sent");
    });
  });

  describe("given a key minted by LangWatch itself", () => {
    // Our own tokens are `{prefix}{lookupId}_{secret}`. Matching on the prefix
    // rather than the body means a truncated one still redacts; `ik-lw-` used
    // to be covered by nothing at all, and `sk-lw-` only by the generic `sk-`
    // rule once the body reached 20 characters.
    const ownKeys: [string, string][] = [
      ["API key", `sk-lw-${BODY.slice(0, 12)}_${BODY.slice(0, 32)}`],
      ["ingest key", `ik-lw-${BODY.slice(0, 12)}_${BODY.slice(0, 32)}`],
      ["legacy personal access token", `pat-lw-${BODY.slice(0, 12)}_${BODY}`],
      ["a short API key", "sk-lw-123af"],
      ["a short ingest key", "ik-lw-123af"],
      ["a short legacy token", "pat-lw-123af"],
    ];

    /** @scenario "A key minted by LangWatch is redacted on its prefix" */
    it("redacts every one of them, however short the body", () => {
      const survived = ownKeys.filter(([, key]) => redact(key).redactedCount === 0);
      expect(survived.map(([kind]) => kind)).toEqual([]);
    });
  });

  describe("given a prefixed key whose body is all hexadecimal", () => {
    /** @scenario "A vendor-prefixed key with an all-hex body is redacted" */
    it("redacts it when a credential segment names it as one", () => {
      expect(redact(`acme_live_${HEX}`).text).toBe("[SECRET]");
      expect(redact(`widget_test_${HEX}`).text).toBe("[SECRET]");
      expect(redact(`store_secret_${HEX}`).text).toBe("[SECRET]");
    });

    /** @scenario "An identifier with an all-hex body is left alone" */
    it("leaves an identifier alone even when it carries the same segment", () => {
      const commit = "commit_key_51d07b547d0a8f3e2c1b9d4a6e7f8091a2b3c4d5";
      expect(redact(commit).text).toBe(commit);
      expect(redact(`trace_token_${HEX}aabbccdd`).redactedCount).toBe(0);
    });
  });

  describe("given credentials the vendor list had missed", () => {
    const missed: [string, string][] = [
      ["Google OAuth client secret", `GOCSPX-${BODY.slice(0, 24)}`],
      ["LangWatch virtual key", `vk-lw-${BODY.slice(0, 12)}_${BODY.slice(0, 32)}`],
      ["a short LangWatch virtual key", "vk-lw-123af"],
      ["Metabase key", `mb_${BODY.slice(0, 44)}`],
      ["an Authorization Token header", `Authorization: Token ${BODY.slice(0, 32)}`],
      ["an Okta SSWS Authorization header", `Authorization: SSWS ${BODY.slice(0, 32)}`],
      ["an Opsgenie GenieKey header", `Authorization: GenieKey ${BODY.slice(0, 32)}`],
      ["a Splunk header", `Authorization: Splunk ${BODY.slice(0, 32)}`],
      ["an OAuth header", `Authorization: OAuth ${BODY.slice(0, 32)}`],
      ["an encrypted PEM block", pemBlock("ENCRYPTED PRIVATE KEY", "MIIabc")],
      ["a PGP private key block", pemBlock("PGP PRIVATE KEY BLOCK", "lQOYBF")],
      ["a PuTTY private key", "PuTTY-User-Key-File-3: ssh-rsa\nPrivate-Lines: 8\nAAAABBBB\n\ntail"],
      ["an embedded kubeconfig key", `client-key-data: ${BODY.slice(0, 44)}`],
      ["an embedded kubeconfig certificate", `client-certificate-data: ${BODY.slice(0, 44)}`],
    ];

    /** @scenario "Credentials the vendor list had missed are redacted" */
    it("redacts every one of them", () => {
      const survived = missed.filter(([, value]) => redact(value).redactedCount === 0);
      expect(survived.map(([label]) => label)).toEqual([]);
    });

    // `vk-lw-` was reaching only the generic shape rule, so it survived on a
    // short body; `PGP PRIVATE KEY BLOCK` broke the PEM anchor on its suffix.
    it("still redacts the credentials that already worked", () => {
      expect(redact(`phx_${BODY.slice(0, 36)}`).redactedCount).toBe(1);
      expect(redact(`Bearer ${BODY.slice(0, 32)}`).redactedCount).toBe(1);
      expect(redact(pemBlock("PRIVATE KEY", "MIIabc")).redactedCount).toBe(1);
    });
  });

  describe("given a key whose body is standard base64", () => {
    // `+` and `/` landing early in the body used to cut the match short of the
    // length floor, so the key was missed. Measured at a 57% miss rate for
    // standard-base64 bodies against 0.5% for base64url.
    /** @scenario "A key with a standard base64 body is redacted" */
    it("redacts it the same as a base64url body", () => {
      expect(redact("acme_aB3dEf+gHi/jKlMnOpQrStUvWx0123456789xY").text).toBe("[SECRET]");
      expect(redact("acme_aB+dEf/gHi+jKlMnOpQrStUvWx0123456789xY").text).toBe("[SECRET]");
    });
  });

  describe("given a key whose prefix is upper or mixed case", () => {
    /** @scenario "A key with an upper or mixed case prefix is redacted" */
    it("redacts it on the same shape rule as a lowercase prefix", () => {
      expect(redact(`LW_${BODY.slice(0, 43)}`).text).toBe("[SECRET]");
      expect(redact(`Xy_${BODY.slice(0, 38)}`).text).toBe("[SECRET]");
    });

    /** @scenario "An environment variable name is not mistaken for a key" */
    it("leaves a bare environment variable name readable", () => {
      for (const name of [
        "AWS_SECRET_ACCESS_KEY",
        "DATABASE_URL_PRODUCTION",
        "LANGWATCH_TELEMETRY_ENDPOINT_OVERRIDE_URL",
      ]) {
        expect(redact(name).text).toBe(name);
      }
    });

    it("still recognises an uppercase digest prefix as a digest", () => {
      const integrity = `SHA512-${BODY.slice(0, 43)}`;
      expect(redact(integrity).text).toBe(integrity);
    });
  });

  describe("given a credential named in prose and then given a value", () => {
    /** @scenario "A credential introduced by name in free text is redacted" */
    it("redacts the value and leaves the words that introduce it", () => {
      const { text } = redact("my api key: h9Kd2Lm4Nq7Pr1Ts5Vw8Xz3");
      expect(text).toBe("my api key: [SECRET]");
    });

    it("redacts a value whose shape alone gives nothing away", () => {
      // Bare lowercase hex: an MD5 digest and a Twilio auth token are the same
      // shape, so only the keyword can tell them apart.
      const { text } = redact("TWILIO_AUTH_TOKEN=a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6");
      expect(text).toBe("TWILIO_AUTH_TOKEN=[SECRET]");
    });

    it("redacts a credential field inside a JSON body", () => {
      const { text } = redact('{"client_secret":"h9Kd2Lm4Nq7Pr1Ts5Vw8Xz3"}');
      expect(text).toBe('{"client_secret":"[SECRET]"}');
    });

    it("redacts basic authorization credentials", () => {
      const { text } = redact("Authorization: Basic dXNlcjpzdXBlcnNlY3JldDEyMw==");
      expect(text).toBe("Authorization: Basic [SECRET]");
    });
  });

  describe("given a typed password holding symbols that also mark templates", () => {
    /** @scenario "A typed password keeps its symbols and is redacted whole" */
    it("redacts a password that starts with $ and holds a lone >", () => {
      const result = redact("Login for me \n\nPassword: $hjkvbn=Tr7>Plmqa3%@wxyz");
      expect(result).toEqual({ text: "Login for me \n\nPassword: [SECRET]", redactedCount: 1 });
    });

    it("redacts a password holding a lone < or ]", () => {
      expect(redact("pwd: Lp4<Rt7#Zk1Xq9mWv2").text).toBe("pwd: [SECRET]");
      expect(redact("passphrase=Rt7]Zk1#Xq9mWv2Lp4").text).toBe("passphrase=[SECRET]");
    });

    it("keeps the brackets that close the code around the password", () => {
      expect(redact("login(password=h9Kd2Lm4Nq7Pr1Ts5Vw8Xz3)").text).toBe(
        "login(password=[SECRET])",
      );
      expect(redact("password=h9Kd2Lm4Nq7Pr1Ts5Vw8Xz3!(old)").text).toBe("password=[SECRET](old)");
      expect(redact("<td>password=h9Kd2Lm4Nq7Pr1Ts5Vw8Xz3</td>").text).toBe(
        "<td>password=[SECRET]</td>",
      );
    });
  });
});

/**
 * The limit on all of the above: over-redaction is a bug of the same
 * severity as a leak — a replay full of `[SECRET]` where commit hashes and
 * file paths used to be is not a usable trace. All strings genuinely occur.
 */
describe("redactSecretsInText, given text that only looks like secrets", () => {
  const leaveAlone: [string, string][] = [
    ["a commit hash", "fix in commit 51d07b547d0a8f3e2c1b9d4a6e7f8091a2b3c4d5"],
    ["short commit hashes", "reverted 5ebf89d6f4 and f05d495818"],
    ["a UUID", "id 550e8400-e29b-41d4-a716-446655440000 done"],
    ["an uppercase UUID", "ID 550E8400-E29B-41D4-A716-446655440000 done"],
    ["trace and span ids", "traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"],
    ["ISO timestamps", "started 2026-08-10T14:32:11.482Z ended 14:32:19.005Z"],
    [
      "a source path",
      "see modules/metric/process/src/services/metric-request-collection.service.ts",
    ],
    ["a path with a line number", "packages/redaction/src/secrets.ts:142"],
    [
      "a URL with query parameters",
      "https://app.langwatch.ai/project/my-project/traces?spanId=abc123",
    ],
    [
      "a base64 data URI",
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    ],
    ["model names", "compared claude-opus-5 with gpt-5-mini and claude-3-5-sonnet-20241022"],
    ["a bedrock model id", "us.anthropic.claude-opus-4-20250514-v1:0"],
    [
      "an open-weight model id with size and quantisation tags",
      "doubleword/nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-NVFP4",
    ],
    [
      "an open-weight model id in a JSON payload",
      '{"model":"nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-NVFP4"}',
    ],
    [
      "a hugging face style model id",
      "Qwen/Qwen3-VL-235B-A22B-Instruct-FP8-dottxt and Meta-Llama-4-Maverick-17B-128E-Instruct-FP8",
    ],
    ["a password read from a call", "password = getPasswordFromVault()"],
    ["a password placeholder in angle brackets", "password: <your-password-goes-here>"],
    ["a braced env reference", "api_key: ${OPENAI_API_KEY_PRODUCTION}"],
    ["a command substitution", "token=$(cat /run/secrets/api_token)"],
    ["a command substitution with arguments", "password=$(getPasswordFromVault --project prod)"],
    ["a template variable", "password: {{database_password_value}}"],
    ["semver bumps", "bumped langwatch from 1.2.1 to 2.6.0 and web to 3.9.0"],
    [
      "a subresource integrity hash",
      "integrity sha512-4Zj6ZL6qF9pQwEr7tYu2Io1pAsDfGh3JkL5mNb8Vc9X",
    ],
    [
      "a docker image digest",
      "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    ],
    ["a content-hashed asset", "dist/assets/index-DxK9mQ2p.js 1,234.56 kB"],
    ["a kubernetes pod name", "pod/langwatch-app-7d9f8c6b5d-x2mnq restarted"],
    ["an AWS ARN", "arn:aws:iam::123456789012:role/langwatch-app-runtime-role"],
    ["a snake_case identifier", "const user_id_1234567890abcdef = row.id;"],
    ["reading an environment variable", "const apiKey = process.env.OPENAI_API_KEY;"],
    ["a property access chain", "const token = config.auth.accessToken.value;"],
    [
      "a path following a credential keyword",
      "token: src/server/app-layer/traces/log-request-collection.service.ts",
    ],
    ["an absolute path", "secret = /etc/langwatch/credentials.yaml"],
    ["an environment variable reference", "export ACME_API_KEY=$ACME_API_KEY"],
    ["a documented placeholder", "OPENAI_API_KEY=your-api-key-here"],
    ["a masked value", "api_key: xxxxxxxxxxxxxxxxxxxx"],
    ["a documented header", "Send the Authorization: Basic <base64-credentials> header."],
    ["a sentence about basic auth", "This uses Basic authentication over TLS."],
    ["a documented bearer header", "Send the Authorization: Bearer <your-token> header."],
    ["prose using the word key", "The key insight is that the token budget was the bottleneck."],
    ["advice about a key", "Set the api key in your .env file before running the tests"],
    ["an API version field", '{"api_version": "2024-10-21", "model": "claude-opus-5"}'],
    ["a request id header", "X-Request-Id: 7f3a9b2c-1d4e-5f6a-8b9c-0d1e2f3a4b5c"],
    ["usage attributes", "gen_ai.usage.input_tokens=15234 gen_ai.usage.output_tokens=892"],
    ["a branch name", "feat/coding-agent-session-events and issue6124/red-team-native"],
    ["already-redacted text", "key now: [SECRET] and token: [SECRET]"],
    [
      "an ordinary agent sentence",
      "I had to kill the other exploring agent because it was burning tokens on the same files.",
    ],
    // Bare high-entropy tokens carrying no prefix. Deliberately untouched: a
    // bare 32-hex credential and a trace id are byte-for-byte identical, so
    // redacting the class would blank the identifiers the product is built to
    // show. Detection needs a prefix or a keyword, and these have neither.
    ["a bare 32-hex token", HEX],
    ["a bare 64-hex token", `${HEX}${HEX}`],
    ["a bare base62 token", BODY],
    ["a bare 21-character nanoid", "V1StGXR8Z5jdHi6BmyT"],
    ["a bare 32-character nanoid", "V1StGXR8Z5jdHi6BmyTV1StGXR8Z5jdH"],
    ["a bare git SHA", "51d07b547d0a8f3e2c1b9d4a6e7f8091a2b3c4d5"],
    ["a bare trace id", "4bf92f3577b34da6a3ce929d0e0e4736"],
    ["a bare span id", "00f067aa0ba902b7"],
    // Environment variable NAMES. Uppercase-underscore is also the shape the
    // shape rule now accepts as a prefix, so these prove the length floor and
    // the character-mix gate still keep a bare name readable.
    ["an AWS environment variable name", "AWS_SECRET_ACCESS_KEY"],
    ["a database environment variable name", "DATABASE_URL_PRODUCTION"],
    ["a long environment variable name", "LANGWATCH_TELEMETRY_ENDPOINT_OVERRIDE_URL"],
    // Identifier prefixes in front of a hex body. The prefixed-hex rule needs a
    // credential segment, and refuses these prefixes even when one is present.
    ["a prefixed commit id", "commit_51d07b547d0a8f3e2c1b9d4a6e7f8091a2b3c4d5"],
    ["a prefixed trace id", "trace_4bf92f3577b34da6a3ce929d0e0e4736"],
    ["a prefixed digest", `digest_${HEX}`],
    [
      "an identifier prefix carrying a credential segment",
      "commit_key_51d07b547d0a8f3e2c1b9d4a6e7f8091a2b3c4d5",
    ],
    ["a trace prefix carrying a credential segment", `trace_token_${HEX}aabbccdd`],
    // Ordinary words that merely contain a vendor prefix as a substring.
    [
      "words containing sk- and ask-",
      "risk-based scoring, disk-usage report, ask-me-anything, mask-sensitive-fields",
    ],
    ["a transcript tag", "<task-notification> and <task-progress>"],
    ["package versions", "@langwatch/gateway-process@3.12.0 and pnpm@10.4.1"],
    // A PostHog project key ships inside published web bundles by design,
    // so blanking it hides telemetry configuration and protects nothing.
    ["a public PostHog project key", `phc_${BODY.slice(0, 43)}`],
    // Record ids. `prefix_<random body>` is how this product and the APIs it
    // talks to mint an id, which is the shape a key is minted in and carries
    // the same entropy, so the prefix is the only thing telling them apart. A
    // sweep of real traces found every one of these being eaten.
    ["a project id", `project_${BODY.slice(0, 29)}`],
    ["a card id", `card_${BODY.slice(0, 29)}`],
    ["a scenario id", `scenario_${BODY.slice(0, 29)}`],
    ["a langy conversation id", `langyconv_${BODY.slice(0, 29)}`],
    ["a provider id", `provider_${BODY.slice(0, 29)}`],
    ["an OpenAI completion id", `chatcmpl-${BODY.slice(0, 29)}`],
    ["an Anthropic tool use id", `toolu_${BODY.slice(0, 29)}`],
    ["a thread id", `thread_${BODY.slice(0, 29)}`],
    ["a run id", `run_${BODY.slice(0, 29)}`],
    ["an assistant id", `asst_${BODY.slice(0, 29)}`],
    // Prose. `key is ...` used to be read as a cue, which made these two
    // ordinary sentences lose everything after the credential word.
    [
      "prose about a digest of a key",
      "a bare digest of an API key is offline-checkable against a list",
    ],
    [
      "prose about an authorization header",
      "the Authorization header is attacker-controlled and can be killed",
    ],
    // A bare `key` field. JSON payloads, OTLP attributes and config
    // dictionaries all name a map entry `key`, so reading the word itself as
    // proof of a credential blanked ids and hashes at ingestion. Each of these
    // is a value the corpus above already keeps on its own, which is what made
    // the cue the only thing destroying them.
    ["a key field holding a content hash", `{"key":"${"a1b2c3d4e5f6".repeat(3)}"}`],
    ["a key field holding a UUID", '{"key":"550e8400-e29b-41d4-a716-446655440000"}'],
    ["a key field holding a record id", `{"key":"project_${BODY.slice(0, 29)}"}`],
    ["a key entry in an OTLP attribute pair", '{"key":"gen_ai.usage.input_tokens"}'],
    ["a key field in YAML holding a commit", `key: ${"9f8e7d6c5b4a3928".repeat(2)}`],
    ["a bare stored object id", `storedobject_000000${BODY.slice(0, 21)}`],
  ];

  /** @scenario "A bare key field holding an identifier is left alone" */
  it("keeps a key field whose value is an identifier, on its own and in a map", () => {
    const hash = "a1b2c3d4e5f6".repeat(3);
    expect(redact(`{"key":"${hash}"}`).text).toBe(`{"key":"${hash}"}`);
    expect(redact(`key: ${hash}`).text).toBe(`key: ${hash}`);
  });

  describe("when a stored media reference is in the text", () => {
    const storedObjectId = generate(KSUID_RESOURCES.STORED_OBJECT).toString();

    /** @scenario "A stored media reference survives secret redaction" */
    it.each([
      ["a slug project id", "local-dev-project"],
      ["a nanoid project id with a separator", `${BODY.slice(0, 8)}_${BODY.slice(8, 20)}`],
      ["a prefixed project id", `project_000000${BODY.slice(0, 21)}`],
    ])("keeps the reference whole under %s", (_label, projectId) => {
      const reference = `{"url":"/api/files/${projectId}/${storedObjectId}"}`;

      expect(redact(reference)).toEqual({ text: reference, redactedCount: 0 });
    });

    /** @scenario "A stored media reference survives secret redaction" */
    it("still redacts a key-shaped value beside the reference", () => {
      const key = `zyq_${BODY.slice(0, 30)}`;
      const text = `/api/files/local-dev-project/${storedObjectId} ${key}`;

      expect(redact(text).text).toBe(`/api/files/local-dev-project/${storedObjectId} [SECRET]`);
    });

    /** @scenario "A stored media reference survives secret redaction" */
    it("still redacts a key whose body carries some other record path", () => {
      const key = `zyq_${BODY.slice(0, 30)}/user_profile`;

      expect(redact(key)).toEqual({ text: "[SECRET]", redactedCount: 1 });
    });

    describe("and the reference ends in a file name", () => {
      const key = `zyq_${BODY.slice(0, 30)}`;
      const slugReference = `/api/files/local-dev-project/${storedObjectId}`;

      /** @scenario "A stored media reference with a file name survives secret redaction" */
      it.each([
        ["a slug project id", "local-dev-project", "reply.wav"],
        ["a slug project id and no extension", "local-dev-project", "voice-turn-2"],
        ["a nanoid project id", `${BODY.slice(0, 8)}_${BODY.slice(8, 20)}`, "IMG_1234.png"],
        ["a prefixed project id", `project_000000${BODY.slice(0, 21)}`, "voice-turn-2.wav"],
        ["a prefixed file name of words", "local-dev-project", "voice_note.ogg"],
        ["a prefixed file name with a number", "local-dev-project", "IMG_2041"],
        ["a file name of words and a year", "local-dev-project", "quarterly_report_2026.pdf"],
        ["a dated file name", "local-dev-project", "Screenshot-2026-12-24.png"],
        ["a camel-case file name", "local-dev-project", "RecordingFinal.m4a"],
      ])("keeps the reference whole under %s", (_label, projectId, fileName) => {
        const reference = `{"url":"/api/files/${projectId}/${storedObjectId}/${fileName}"}`;

        expect(redact(reference)).toEqual({ text: reference, redactedCount: 0 });
      });

      /** @scenario "A stored media reference with a file name survives secret redaction" */
      it.each([
        [
          "beside the reference",
          `${slugReference}/reply.wav ${key}`,
          `${slugReference}/reply.wav [SECRET]`,
        ],
        [
          "as its query string",
          `${slugReference}/reply.wav?${key}`,
          `${slugReference}/reply.wav?[SECRET]`,
        ],
        [
          "as a named query value",
          `${slugReference}/reply.wav?token=${key}`,
          `${slugReference}/reply.wav?token=[SECRET]`,
        ],
        [
          "as the query string of a reference without a file name",
          `${slugReference}?${key}`,
          `${slugReference}?[SECRET]`,
        ],
        ["as the file name", `${slugReference}/${key}.wav`, "/api/files/[SECRET].wav"],
        ["as the file name without an extension", `${slugReference}/${key}`, "/api/files/[SECRET]"],
        [
          "as the start of the file name",
          `${slugReference}/${key}-reply.wav`,
          "/api/files/[SECRET].wav",
        ],
        [
          "as the end of the file name",
          `${slugReference}/reply-${key}.wav`,
          "/api/files/[SECRET].wav",
        ],
        [
          "in lower case as the file name",
          `${slugReference}/${key.toLowerCase()}.wav`,
          "/api/files/[SECRET].wav",
        ],
        [
          "of letters-only and digits-only runs as the file name",
          `${slugReference}/zyq_aBcDeFgHiJkLmNoPqRsTuVwXyZ_23456789`,
          "/api/files/[SECRET]",
        ],
      ])("still redacts a key-shaped value %s", (_label, text, expected) => {
        expect(redact(text).text).toBe(expected);
      });
    });
  });

  /** @scenario "A qualified key name is still a credential" */
  it("still redacts once a credential word qualifies the key", () => {
    const material = "a1b2c3d4e5f6".repeat(3);
    for (const name of ["api_key", "secret_key", "apiKey", "x-api-key"]) {
      expect(redact(`${name}: ${material}`).text).toBe(`${name}: [SECRET]`);
    }
  });

  /** @scenario "Ordinary identifiers are never mistaken for secrets" */
  it("leaves every one of them exactly as written", () => {
    const mangled = leaveAlone
      .filter(([, input]) => redact(input).text !== input)
      .map(([label, input]) => `${label}: ${redact(input).text}`);
    expect(mangled).toEqual([]);
  });

  /** @scenario "A placeholder standing in for a credential stays readable" */
  it("leaves a placeholder and an environment variable reference readable", () => {
    expect(redact("OPENAI_API_KEY=your-api-key-here").text).toBe(
      "OPENAI_API_KEY=your-api-key-here",
    );
    expect(redact("export ACME_API_KEY=$ACME_API_KEY").text).toBe(
      "export ACME_API_KEY=$ACME_API_KEY",
    );
  });

  /** @scenario "Ordinary identifiers are never mistaken for secrets" */
  it("keeps a snake case name that only contains sk- after an underscore", () => {
    const text = "model=cache_sk-learn-random-forest-v2";

    expect(redact(text)).toEqual({ text, redactedCount: 0 });
  });
});

describe("redactSecretsInText, given chat workspace record ids", () => {
  const ID_BODY = "000000DSUx4UGfCpVOBd4uE0mwEL2";
  const recordIds = ["agent", "message", "channel", "workspace", "feeditem"].map(
    (prefix) => `${prefix}_${ID_BODY}`,
  );

  /** @scenario "A chat workspace record id survives secret redaction" */
  it.each(recordIds)("keeps %s whole in free text", (recordId) => {
    const text = `replied to ${recordId} in the thread`;

    expect(redact(text)).toEqual({ text, redactedCount: 0 });
  });

  /** @scenario "A chat workspace record id survives secret redaction" */
  it.each([
    ["a URL path", `GET /agents/agent_${ID_BODY}/messages/message_${ID_BODY}`],
    ["a word after the id", `channel_${ID_BODY}_reply`],
    ["a word before the id", `reply_message_${ID_BODY}`],
  ])("keeps ids joined into %s", (_label, text) => {
    expect(redact(text)).toEqual({ text, redactedCount: 0 });
  });

  /** @scenario "A chat workspace record id survives secret redaction" */
  it("still redacts a provider key written next to a record id", () => {
    const key = `sk-proj-${BODY.slice(0, 40)}`;
    const recordId = `message_${ID_BODY}`;

    expect(redact(`${recordId} ${key}`).text).toBe(`${recordId} [SECRET]`);
  });

  /** @scenario "A chat workspace record id survives secret redaction" */
  it("still redacts a key caught on shape alone next to a record id", () => {
    const key = `zyq_${BODY.slice(0, 30)}`;
    const recordId = `channel_${ID_BODY}`;

    expect(redact(`${recordId},${key}`).text).toBe(`${recordId},[SECRET]`);
  });

  /** @scenario "A chat workspace record id survives secret redaction" */
  it("still redacts a provider key joined to a record id by an underscore", () => {
    const key = `sk-proj-${BODY.slice(0, 40)}`;
    const recordId = `message_${ID_BODY}`;

    expect(redact(`${recordId}_${key}`).text).toBe(`${recordId}_[SECRET]`);
  });

  /** @scenario "A chat workspace record id survives secret redaction" */
  it("still redacts a provider key joined to a record id by a hyphen", () => {
    const key = `sk-proj-${BODY.slice(0, 40)}`;
    const recordId = `message_${ID_BODY}`;

    expect(redact(`${recordId}-${key}`).text).toBe(`${recordId}-[SECRET]`);
  });

  /** @scenario "A chat workspace record id survives secret redaction" */
  it("still redacts a provider key written straight after a hyphen", () => {
    const key = `sk-proj-${BODY.slice(0, 40)}`;
    const recordId = `message_${ID_BODY}`;

    expect(redact(`${recordId} -${key}`).text).toBe(`${recordId} -[SECRET]`);
  });
});

describe("redactSecretsInText, given a key that starts with a chat workspace word", () => {
  /** @scenario "A key that only starts with a chat workspace word is still redacted" */
  it.each([
    ["a key named after the word", `agent_token_${BODY.slice(0, 40)}`],
    ["a secret named after the word", `workspace_secret_${BODY.slice(0, 40)}`],
    ["a body longer than a record id", `agent_${BODY.slice(0, 40)}`],
    ["a 30 character body", `agent_${BODY.slice(0, 30)}`],
    ["a 32 character body", `message_${BODY.slice(0, 32)}`],
    ["an upper case prefix", `WORKSPACE_${BODY.slice(0, 29)}`],
    ["a hyphen after the word", `channel-${BODY.slice(0, 29)}`],
    ["an id-length body with one leading zero", `workspace_0${BODY.slice(0, 28)}`],
  ])("redacts %s", (_label, key) => {
    expect(redact(`use ${key} here`).text).toBe("use [SECRET] here");
  });

  /** @scenario "A key that only starts with a chat workspace word is still redacted" */
  it.each(["_", "__", "/", "_x_"])("redacts a bare key glued to a record id by %s", (glue) => {
    const text = `message_000000DSUx4UGfCpVOBd4uE0mwEL2${glue}${BODY.slice(0, 40)}`;

    expect(redact(text).text).toBe("[SECRET]");
  });

  /** @scenario "A key that only starts with a chat workspace word is still redacted" */
  it.each(["/", "_", "+"])("redacts a key holding slashes glued to a record id by %s", (glue) => {
    const key = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

    expect(redact(`message_000000DSUx4UGfCpVOBd4uE0mwEL2${glue}${key}`).text).toBe("[SECRET]");
  });

  /** @scenario "A key that only starts with a chat workspace word is still redacted" */
  it.each([
    "+ABCDEFGH12+IJKLMNOP34+Qrstuvw56",
    "_Abc1_Def2_Ghi3_Jkl4_Mno5_Pqr6_Stu7",
    "_abcd1234_efgh5678_ijkl9012_mnop3456",
    "/Abcdefghijklmnop/Qrstuvwxyzabcdef",
  ])("redacts a key built from word-like pieces glued to a record id (%s)", (glued) => {
    expect(redact(`message_000000DSUx4UGfCpVOBd4uE0mwEL2${glued}`).text).toBe("[SECRET]");
  });

  /** @scenario "A key that only starts with a chat workspace word is still redacted" */
  it("keeps a lower case word of up to 16 letters after a record id", () => {
    const text = "channel_000000DSUx4UGfCpVOBd4uE0mwEL2_conversationlogs";

    expect(redact(text)).toEqual({ text, redactedCount: 0 });
  });

  /** @scenario "A key that only starts with a chat workspace word is still redacted" */
  it("redacts a lower case run longer than 16 letters after a record id", () => {
    const text = "channel_000000DSUx4UGfCpVOBd4uE0mwEL2_internationalization";

    expect(redact(text).text).toBe("[SECRET]");
  });

  /** @scenario "A key that only starts with a chat workspace word is still redacted" */
  it("redacts a shape-only key joined to a record id by a hyphen", () => {
    const key = `zyq_${BODY.slice(0, 30)}`;

    expect(redact(`channel_000000DSUx4UGfCpVOBd4uE0mwEL2-${key}`).text).toBe("[SECRET]");
  });
});

describe("redactSecretsInText, given a long run of separators after a short prefix", () => {
  /** @scenario "A large payload is scanned within the ingestion budget" */
  it("completes well inside the ingestion budget", () => {
    const text = `ab_${"-".repeat(64_000)}Xy12Ab34Cd56Ef78Gh90Ij12Kl`;

    expect(cpuTime(() => redact(text))).toBeLessThan(500);
  });
});

describe("redactSecretsInText, given a payload the size of the scan budget", () => {
  /** @scenario "A large payload is scanned within the ingestion budget" */
  it("completes well inside the ingestion budget", () => {
    const chunk =
      "The agent read modules/trace/process/src/services/trace-legacy-read.service.ts at " +
      "2026-08-10T14:32:11.482Z, commit 51d07b547d0a8f3e2c1b9d4a6e7f8091a2b3c4d5, " +
      'model claude-opus-5, {"input_tokens":15234,"cost_usd":0.0412}\n';
    const payload = chunk.repeat(Math.ceil(200_000 / chunk.length));

    const elapsedMs = cpuTime(() => {
      expect(redact(payload.slice(0, 200_000)).redactedCount).toBe(0);
    });
    expect(elapsedMs).toBeLessThan(2_000);
  });

  describe("when the input is shaped to stall a careless pattern", () => {
    const adversarial: [string, string][] = [
      ["a long underscore run", "a_".repeat(50_000)],
      ["a long hyphen run", "a-".repeat(50_000)],
      ["a keyword followed by filler", `api_key: ${"a".repeat(100_000)}`],
      ["repeated keywords", "password=".repeat(20_000)],
      ["a keyword followed by unclosed brackets", `password: ${"<(".repeat(50_000)}`],
      ["repeated open quotes", `${'api_key:"'.repeat(20_000)}x`],
      // Lowercase prose is the worst case for the connection-URL rule, whose
      // scheme is a run of letters. With the scheme leading the match every
      // letter in the text started a scan for a "://" that is not there.
      ["lowercase prose with no URL in it", "the dashboard stopped loading ".repeat(8_000)],
      ["one URL per line", "postgres://svc:pw@10.0.0.4:5432/app\n".repeat(6_000)],
      ["a scheme-shaped run with no separator", `${"a".repeat(100_000)}://`],
    ];

    for (const [label, input] of adversarial) {
      it(`stays linear on ${label}`, () => {
        expect(cpuTime(() => redact(input.slice(0, 250_000)))).toBeLessThan(2_000);
      });
    }
  });
});

/**
 * A customer's `sk-.*` (their provider wasn't covered by built-ins) shredded
 * their own transcripts: it fired inside "task-" and ran to the end of the
 * line. These pin both halves of the fix and that the pattern still works.
 */
describe("redactSecretsInText, given a hand-written custom pattern", () => {
  const userPattern = () => compileSecretPatterns(["sk-.*"]);

  describe("when ordinary words merely contain the pattern's literal", () => {
    const transcriptText = [
      "<task-notification>",
      "</task-notification>",
      "<task-notification>agent finished</task-notification> and then it stopped",
      "<system-reminder>The user has not replied yet.</system-reminder>",
      "TaskCreate returned a new agent id",
      "we took a risk-based approach to the migration",
      "disk-usage is at 84% on the clickhouse node",
      "ask-follow-up was disabled for this run",
      "the mask-sensitive-fields flag is on",
      "flask-restful is not a dependency here",
      "moved the desk-check to the review step",
    ];

    /** @scenario "A custom pattern does not fire inside an ordinary word" */
    it("leaves every one of them exactly as written", () => {
      const custom = userPattern();
      const mangled = transcriptText.filter((line) => redact(line, custom).text !== line);
      expect(mangled).toEqual([]);
    });

    it("leaves them alone under the built-in rules too", () => {
      const mangled = transcriptText.filter((line) => redact(line).text !== line);
      expect(mangled).toEqual([]);
    });
  });

  describe("when the pattern ends in a wildcard", () => {
    /** @scenario "A custom pattern does not swallow the rest of the line" */
    it("replaces the credential and leaves the words after it", () => {
      const { text } = redact(
        "the key is sk-proj-abc123def456 and the model is gpt-5-mini",
        userPattern(),
      );
      expect(text).toBe("the key is [SECRET] and the model is gpt-5-mini");
    });

    it("stops at the closing quote inside a JSON body", () => {
      const { text, redactedCount } = redact(
        '{"api_key":"sk-proj-abc123def456","model":"gpt-5-mini"}',
        userPattern(),
      );
      expect(text).toBe('{"api_key":"[SECRET]","model":"gpt-5-mini"}');
      expect(redactedCount).toBe(1);
    });
  });

  describe("when the credential the pattern was written for shows up", () => {
    /** @scenario "A custom pattern still redacts the credential it was written for" */
    it("redacts it", () => {
      const { text } = redact("sk-notarealprovider-abc123def456", userPattern());
      expect(text).toBe("[SECRET]");
    });
  });

  describe("when the author anchored the pattern themselves", () => {
    it("compiles it exactly as written", () => {
      // A leading \b means the author already said where it may start, so the
      // guard must not be added on top and change what they asked for.
      const custom = compileSecretPatterns([String.raw`\bacme_[a-z0-9]{8,}`]);
      expect(redact("token acme_abcd1234 end", custom).text).toBe("token [SECRET] end");
    });
  });
});

describe("overBroadSecretPatternProbe", () => {
  describe("given a pattern that would match ordinary text", () => {
    /** @scenario "A pattern that would match ordinary text is reported as too broad" */
    it("reports the ordinary text it would erase", () => {
      expect(overBroadSecretPatternProbe(".*")).not.toBeNull();
      expect(overBroadSecretPatternProbe("\\w+")).not.toBeNull();
      expect(overBroadSecretPatternProbe("[a-z]+")).not.toBeNull();
      expect(overBroadSecretPatternProbe("[\\s\\S]*")).not.toBeNull();
    });
  });

  describe("given a pattern that describes an actual credential", () => {
    for (const pattern of [
      "acme_live_[a-z0-9]{8,}",
      "sk-[A-Za-z0-9]{20,}",
      String.raw`\bzyq_[A-Za-z0-9]{40}`,
      // Safe once the compile guard adds the word boundary this probe shares.
      "sk-.*",
    ]) {
      it(`accepts ${pattern}`, () => {
        expect(overBroadSecretPatternProbe(pattern)).toBeNull();
      });
    }
  });

  describe("given a pattern that does not compile", () => {
    it("defers to the caller's own compile check", () => {
      expect(overBroadSecretPatternProbe("[unclosed")).toBeNull();
    });
  });

  describe("given a blank pattern", () => {
    // An unfinished row in the settings UI, not a pattern that eats everything.
    // Guarded, an empty pattern matches at index 0 of every probe, so without
    // the blank check the customer is told their empty row is over-broad.
    it("reports nothing, so an empty row is not an error", () => {
      expect(overBroadSecretPatternProbe("")).toBeNull();
      expect(overBroadSecretPatternProbe("   ")).toBeNull();
    });
  });

  describe("given a broad pattern wrapped in a named capture group", () => {
    // `(?<name>` opens the same way a lookbehind does. Reading it as an anchor
    // skipped the word-boundary guard, which is the whole defence here.
    it("guards it like any other unanchored pattern", () => {
      expect(overBroadSecretPatternProbe("(?<key>sk-.*)")).toBeNull();
      expect(
        redact("a <task-notification> here", compileSecretPatterns(["(?<key>sk-.*)"])).text,
      ).toBe("a <task-notification> here");
    });

    // A real lookbehind is still the author's own anchor, so it is compiled
    // exactly as written and the probe reports what it would really erase.
    it("still treats a real lookbehind as the author's own anchor", () => {
      expect(overBroadSecretPatternProbe("(?<=the )user")).toBe(
        "the user asked the agent to summarise the meeting notes",
      );
    });
  });
});

describe("isSensitiveAttributeKey, given a camelCase name", () => {
  // The separator-only rule was blind to every camelCase and PascalCase name,
  // which is most of them in a JSON payload. `SecretString` is AWS Secrets
  // Manager's own field for the secret itself.
  describe("when the name says it holds a credential", () => {
    /** @scenario "A camelCase credential name is recognised" */
    it("recognises it", () => {
      const missed = [
        "signingSecret",
        "bearerToken",
        "webhookSecret",
        "masterKey",
        "encryptionKey",
        "SecretAccessKey",
        "AccessKeyId",
        "SecretString",
        "SecretBinary",
        "AuthorizationToken",
        "PasswordHash",
        "verificationToken",
        "rootPassword",
        "credentialsJson",
      ].filter((name) => !isSensitiveAttributeKey(name));
      expect(missed).toEqual([]);
    });
  });

  describe("when the name merely contains key or token", () => {
    // Bare `key` and `token` are far more often an id or a count, so they need
    // a qualifying word in front before they name a credential.
    /** @scenario "An ordinary name containing key or token is not a credential" */
    it("leaves it alone", () => {
      const fired = [
        "idempotency_key",
        "partition_key",
        "cacheKey",
        "sortKey",
        "primaryKey",
        "gen_ai.usage.input_tokens",
        "tokenCount",
        "keyboardLayout",
        "monkeyPatch",
      ].filter((name) => isSensitiveAttributeKey(name));
      expect(fired).toEqual([]);
    });
  });
});

describe("redactSecretsInText, given a whitespace separator", () => {
  describe("when the value looks like key material", () => {
    /** @scenario "A credential after a whitespace separator is redacted" */
    it("redacts it", () => {
      expect(redact(`Authorization ${BODY.slice(0, 30)}`).redactedCount).toBe(1);
      expect(redact(`api key ${HEX}`).text).toBe("api key [SECRET]");
    });
  });

  describe("when the words after it are ordinary prose", () => {
    // Accepting whitespace on the same terms as `:` matched thousands of prose
    // spans on a real corpus. The value has to look like key material itself.
    /** @scenario "Prose following a credential word is left alone" */
    it("leaves the sentence intact", () => {
      const prose = [
        "a bare digest of an API key is offline-checkable against a list",
        "the Authorization header is attacker-controlled and can be killed",
        "the secret sauce here is careful measurement of everything",
        "your password should be long and memorable and never reused",
      ];
      const mangled = prose.filter((line) => redact(line).text !== line);
      expect(mangled).toEqual([]);
    });
  });

  describe("when the payload carries a JSON-escaped newline", () => {
    // Span content arrives JSON-encoded, so a literal two-character `\n` sits
    // in the text. A value running through one crossed logical lines and got
    // past the `$VAR` and code-expression guards.
    /** @scenario "A JSON-escaped newline does not extend a credential value" */
    it("stops the value at the escape, as it does at a real newline", () => {
      const escaped = "api_key = $OPENAI_API_KEY\\nnext line here";
      // The fixture must carry the two characters a backslash and an n, not a
      // real newline: a real one already terminated the value before the fix,
      // so a test built on one passes without exercising anything.
      expect(escaped).toContain("\\n");
      expect(escaped.includes("\u000a")).toBe(false);
      expect(redact(escaped).text).toBe(escaped);

      const withRealNewline = "api_key = $OPENAI_API_KEY\nnext line here";
      expect(redact(withRealNewline).text).toBe(withRealNewline);

      const terraform = "github_token_secret = local.github_token_secret_name";
      expect(redact(terraform).text).toBe(terraform);
    });
  });

  describe("given a skip list", () => {
    const RUN_ID = "unlisted_0005FFcHZ7IBvPE1OSWymml0ikKqB";

    it("leaves the named rules out of the scan", () => {
      expect(redact(RUN_ID).text).toBe("[SECRET]");
      expect(
        redactSecretsInText({
          text: RUN_ID,
          skipRuleIds: SHAPE_ONLY_SECRET_RULE_IDS,
        }).text,
      ).toBe(RUN_ID);
    });

    it("keeps every other rule running", () => {
      const key = `sk-ant-api03-${BODY}`;
      expect(
        redactSecretsInText({
          text: key,
          skipRuleIds: SHAPE_ONLY_SECRET_RULE_IDS,
        }).text,
      ).toBe("[SECRET]");
    });

    // A custom pattern is the customer's own decision about their own data, so
    // a skip list the platform passes must not reach it.
    it("keeps the custom patterns running", () => {
      expect(
        redactSecretsInText({
          text: RUN_ID,
          customPatterns: compileSecretPatterns(["unlisted_[A-Za-z0-9]+"]),
          skipRuleIds: SHAPE_ONLY_SECRET_RULE_IDS,
        }).text,
      ).toBe("[SECRET]");
    });

    it("scans a payload over the budget with the same skip list", () => {
      const filler = "x".repeat(SCAN_BUDGET);
      const { text } = redactSecretsInText({
        text: `${filler} ${RUN_ID}`,
        skipRuleIds: SHAPE_ONLY_SECRET_RULE_IDS,
      });
      expect(text).toContain(RUN_ID);
    });
  });
});

describe("compileSecretPatterns", () => {
  describe("given an uncompilable pattern", () => {
    it("skips it without throwing", () => {
      const compiled = compileSecretPatterns(["valid[0-9]+", "("]);
      expect(compiled).toHaveLength(1);
    });
  });
});

describe("isSensitiveAttributeKey", () => {
  describe("given a sensitive attribute name", () => {
    for (const key of [
      "Authorization",
      "x-api-key",
      "DB_PASSWORD",
      "client_secret",
      "set-cookie",
    ]) {
      it(`flags ${key}`, () => {
        expect(isSensitiveAttributeKey(key)).toBe(true);
      });
    }
  });

  describe("given an ordinary metadata key", () => {
    for (const key of ["model", "latency", "gen_ai.usage.input_tokens", "span.name"]) {
      it(`does not flag ${key}`, () => {
        expect(isSensitiveAttributeKey(key)).toBe(false);
      });
    }
  });
});

describe("BUILTIN_SECRET_RULES", () => {
  it("exposes one entry per built-in value rule for the UI", () => {
    expect(BUILTIN_SECRET_RULES.length).toBeGreaterThanOrEqual(8);
    expect(BUILTIN_SECRET_RULES.every((r) => r.id && r.description)).toBe(true);
  });

  it("lists the rules that catch a vendor nobody added and a named value", () => {
    const ids = BUILTIN_SECRET_RULES.map((rule) => rule.id);
    expect(ids).toContain("vendor_api_key");
    expect(ids).toContain("shaped_api_key");
    expect(ids).toContain("sensitive_assignment");
  });
});

describe("SHAPE_ONLY_SECRET_RULE_IDS", () => {
  // A skip list is silent when it misses: a renamed rule leaves the caller
  // asking for a rule that no longer exists, the scan runs every rule, and
  // nothing says so until an id is eaten in production again.
  it("names rules that exist", () => {
    const ids = new Set(BUILTIN_SECRET_RULES.map((rule) => rule.id));
    const unknown = SHAPE_ONLY_SECRET_RULE_IDS.filter((id) => !ids.has(id));
    expect(unknown).toEqual([]);
  });
});

describe("detectSecretsInText", () => {
  describe("given text with a provider key", () => {
    it("reports the rule that matched and where, without altering the text", () => {
      const input = "key sk-proj-aB3dEf_gHi-jKlMnOpQrStUvWx0123456789xY here";
      const matches = detectSecretsInText({ text: input });
      expect(matches).toHaveLength(1);
      expect(matches[0]!.ruleId).toBe("provider_api_key");
      // The detector never mutates the input.
      expect(input).toContain("sk-proj-");
    });
  });

  describe("given text with a connection URL", () => {
    /** @scenario "A reported connection URL spans the whole URL" */
    it("reports a span that starts at the scheme, not at the colon", () => {
      // The rule reads the scheme in a lookbehind so that it can anchor on the
      // literal, which keeps the scheme out of the regex match. The credential
      // still begins at the scheme, so the reported span has to as well.
      const input = "db postgres://user:hunter2@db.internal:5432/app end";
      const matches = detectSecretsInText({ text: input });
      expect(matches).toHaveLength(1);
      expect(matches[0]!.ruleId).toBe("url_credentials");
      expect(input.slice(matches[0]!.start, matches[0]!.end)).toBe("postgres://user:hunter2@");
    });

    it("starts the span at the scheme that introduces the URL", () => {
      const input = "jdbc:postgresql://svc:9f8e7d6c@10.0.0.4:5432/app";
      const matches = detectSecretsInText({ text: input });
      expect(input.slice(matches[0]!.start, matches[0]!.end)).toBe("postgresql://svc:9f8e7d6c@");
    });
  });

  describe("given text with several distinct secrets", () => {
    it("reports each one", () => {
      const matches = detectSecretsInText({
        text: `aws AKIAIOSFODNN7EXAMPLE and gh ghp_${"a".repeat(36)}`,
      });
      const ruleIds = matches.map((m) => m.ruleId).toSorted();
      expect(ruleIds).toEqual(["aws_access_key_id", "github_token"]);
    });
  });

  describe("given a custom pattern", () => {
    it("reports it as a custom_pattern match", () => {
      const custom = compileSecretPatterns(["acme_live_[a-z0-9]{8,}"]);
      const matches = detectSecretsInText({
        text: "token acme_live_abcd1234 end",
        customPatterns: custom,
      });
      expect(matches).toHaveLength(1);
      expect(matches[0]!.ruleId).toBe("custom_pattern");
    });
  });

  describe("given ordinary text", () => {
    it("returns no matches", () => {
      expect(detectSecretsInText({ text: "the user said thanks" })).toEqual([]);
    });
  });

  describe("given a skip list", () => {
    // The evaluator reports what redaction scrubs, so the two read the same
    // skip list or they disagree about the same string.
    it("leaves the named rules out of the report", () => {
      const runId = "unlisted_0005FFcHZ7IBvPE1OSWymml0ikKqB";
      expect(detectSecretsInText({ text: runId })).toHaveLength(1);
      expect(
        detectSecretsInText({
          text: runId,
          skipRuleIds: SHAPE_ONLY_SECRET_RULE_IDS,
        }),
      ).toEqual([]);
    });
  });

  describe("given already-redacted text carrying a [SECRET] marker", () => {
    it("does not re-detect the marker as a secret", () => {
      expect(detectSecretsInText({ text: "authorization: [SECRET]" })).toEqual([]);
    });
  });

  describe("given one credential that several rules all recognise", () => {
    /** @scenario "One credential is reported as one leak" */
    it("reports it once, under the most specific rule", () => {
      // Named in prose, vendor-recognisable, and key-shaped all at once.
      const matches = detectSecretsInText({
        text: "api_key: sk-proj-aB3dEf_gHi-jKlMnOpQrStUvWx0123456789xY",
      });

      expect(matches).toHaveLength(1);
      expect(matches[0]!.ruleId).toBe("provider_api_key");
    });

    it("reports an unknown vendor's key once", () => {
      const matches = detectSecretsInText({
        text: "key now: zyq_8fK2mQ7pXvL4nR9sT1wZ3yB6cD0eG5hJ2kM4pQ7rS9t",
      });

      expect(matches).toHaveLength(1);
      expect(matches[0]!.ruleId).toBe("shaped_api_key");
    });

    it("still reports two distinct credentials separately", () => {
      const matches = detectSecretsInText({
        text: `aws AKIAIOSFODNN7EXAMPLE and gitlab glpat-${BODY.slice(0, 21)}`,
      });

      expect(matches.map((match) => match.ruleId).toSorted()).toEqual([
        "aws_access_key_id",
        "vendor_api_key",
      ]);
    });
  });
});

describe("redactSecretsInText, stored-object media URLs (#8077)", () => {
  // Minted the way the stored-object service mints them, so the fixtures
  // follow the id format instead of freezing one.
  const STORED_OBJECT_ID = generate(KSUID_RESOURCES.STORED_OBJECT).toString();
  const DEV_STORED_OBJECT_ID = new Node("dev", undefined, (components) => new Ksuid(components))
    .generate(KSUID_RESOURCES.STORED_OBJECT)
    .toString();
  const LEGACY_STORED_OBJECT_ID = "so_000000000002Ckax9GYtOrWQlpTOa";

  describe("given an /api/files reference whose project id has no allowlisted prefix", () => {
    it("keeps the URL intact instead of eating the path as one token", () => {
      const url = `/api/files/local-dev-project/${STORED_OBJECT_ID}`;

      const { text, redactedCount } = redactSecretsInText({ text: url });

      expect(text).toBe(url);
      expect(redactedCount).toBe(0);
    });

    it("keeps an env-prefixed id from a non-prod deployment intact", () => {
      const url = `/api/files/local-dev-project/${DEV_STORED_OBJECT_ID}`;

      const { text, redactedCount } = redactSecretsInText({ text: url });

      expect(text).toBe(url);
      expect(redactedCount).toBe(0);
    });

    it("keeps a reference that names its file after the id intact", () => {
      const url = `/api/files/local-dev-project/${STORED_OBJECT_ID}/photo.png`;

      const { text, redactedCount } = redactSecretsInText({ text: url });

      expect(text).toBe(url);
      expect(redactedCount).toBe(0);
    });

    it("keeps it intact inside span content too", () => {
      const content = `{"type":"audio","url":"/api/files/local-dev-project/${STORED_OBJECT_ID}"}`;

      const { text } = redactSecretsInText({ text: content });

      expect(text).toBe(content);
    });
  });

  describe("given the production, id-only and legacy URL shapes", () => {
    it("keeps a project_-prefixed reference intact", () => {
      const url = `/api/files/project_awkQTIH4hwMYdL8KsHbo1/${STORED_OBJECT_ID}`;

      const { text } = redactSecretsInText({ text: url });

      expect(text).toBe(url);
    });

    it("keeps an id-only reference intact", () => {
      const url = `/api/files/${STORED_OBJECT_ID}`;

      const { text, redactedCount } = redactSecretsInText({ text: url });

      expect(text).toBe(url);
      expect(redactedCount).toBe(0);
    });

    it("keeps a legacy so_ id imported from the old index intact", () => {
      const url = `/api/files/local-dev-project/${LEGACY_STORED_OBJECT_ID}/photo.png`;

      const { text } = redactSecretsInText({ text: url });

      expect(text).toBe(url);
    });
  });

  describe("given a key-shaped secret ahead of a stored-object reference", () => {
    it("redacts it when the id is followed by a filename", () => {
      const input = `creds acme_Zx9Qm2Lp7Rt4Vw8sBn6Dc3Fy5Hj1Kq0M/${STORED_OBJECT_ID}/photo.png here`;

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).not.toContain("Zx9Qm2Lp7Rt4Vw8sBn6Dc3Fy5Hj1Kq0M");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });

    it("redacts a key-shaped last segment the id does not vouch for", () => {
      const input = `path local-dev-project/${STORED_OBJECT_ID}/Ke6Ng1Jd5Hf0Cu3Tb9Wm4Xp2Zr8Nq1 here`;

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).not.toContain("Ke6Ng1Jd5Hf0Cu3Tb9Wm4Xp2Zr8Nq1");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });
  });

  describe("given a bare so_-prefixed value that IS key-shaped", () => {
    // `so` earns no prefix exemption: two letters is the shape vendors mint
    // keys in. Only a value matching a stored-object id IN FULL is exempt.
    it("redacts it like any other unknown-vendor key", () => {
      const input = "creds so_Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0 here";

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).not.toContain("Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });

    it("still redacts it behind a benign path head", () => {
      // The outer match spans the whole token, and declining it on the tail
      // prefix alone would consume the key-shaped value unredacted — a costume
      // the bare value cannot wear, so the path must not lend it one.
      const input = "path local-dev-project/so_Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0 here";

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).not.toContain("Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });
  });

  describe("given a shaped key that carries a slash but no record-id tail", () => {
    it("still redacts it, so the guard costs no recall", () => {
      const input = "creds acme_Zx9Qm2Lp7Rt4Vw8s/Yb3Ke6Ng1Jd5Hf0Cu here";

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).toContain("[SECRET]");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });
  });

  describe("given a credential followed by a record reference in one span", () => {
    // The record id says what the span points at, not what the earlier
    // segments carry. Exempting the whole span on the tail alone would hand
    // any secret a costume: append `/<stored-object id>` and walk past.
    it("redacts the span whole — the reference does not launder the key ahead of it", () => {
      const input = `creds acme_Zx9Qm2Lp7Rt4Vw8sBn6Dc3Fy5Hj1Kq0M/${STORED_OBJECT_ID} here`;

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).not.toContain("Zx9Qm2Lp7Rt4Vw8sBn6Dc3Fy5Hj1Kq0M");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });

    it("redacts a credential the slashes split into sub-floor fragments", () => {
      // A slash is a valid character INSIDE the bodies this rule accepts, so
      // a key can arrive pre-split: each fragment under the 26-char shape
      // floor, the joint head unmistakably a key. Per-segment checks alone
      // would wave the whole span through on the record tail.
      const input = `creds acme_Zx9Qm2Lp7Rt4/Vw8sBn6Dc3Fy5Hj1Kq0M/${STORED_OBJECT_ID} here`;

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).not.toContain("Vw8sBn6Dc3Fy5Hj1Kq0M");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });

    it("redacts a key-shaped fragment padded with low-entropy segments", () => {
      // The joint head's entropy can be dragged under the floor by filler;
      // the per-segment view still catches the fragment that IS a key.
      const input = `creds acme_Zx9Qm2Lp7Rt4Vw8sBn6Dc3Fy5Hj1Kq0M/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/${STORED_OBJECT_ID} here`;

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).not.toContain("Zx9Qm2Lp7Rt4Vw8sBn6Dc3Fy5Hj1Kq0M");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });

    it("redacts when a record PREFIX fronts a key-shaped id — the prefix alone is no proof", () => {
      // A `project_` tail must be a validated record-id shape, not any
      // high-entropy value wearing the prefix; else `/project_<secret>`
      // launders the key ahead of it just as a bare costume would.
      const input = "creds acme_Zx9Qm2Lp7Rt4Vw8s/project_Ke6Ng1Jd5Hf0Cu3Tb9Wm4Xp2Zr8Nq1 here";

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).not.toContain("Ke6Ng1Jd5Hf0Cu3Tb9Wm4Xp2Zr8Nq1");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });
  });

  describe("given a slash-carrying key whose tail apes a digest or uuid prefix", () => {
    // The tail bypass is RECORD ids only, not the wider non-credential
    // family: `sha`/`uuid`/`phc` on the terminal segment say nothing about
    // the rest of the span, and treating them as a pass would hand any
    // credential a costume — end it in `sha_…` and walk past the filter.
    it("still redacts a key whose last segment starts with sha_", () => {
      const input = "creds acme_Zx9Qm2Lp7Rt4Vw8s/sha_Ke6Ng1Jd5Hf0Cu3Tb9 here";

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).toContain("[SECRET]");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });

    it("still redacts a key whose last segment starts with uuid-", () => {
      const input = "creds acme_Zx9Qm2Lp7Rt4Vw8s/uuid-Ke6Ng1Jd5Hf0Cu3Tb9 here";

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).toContain("[SECRET]");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });

    it("still redacts a key whose last segment starts with so_ but is no stored-object id", () => {
      // The `so_` twin of the `sha_` case: a sub-floor head and a tail that
      // borrows the prefix without being a stored-object id. The full body
      // is key-shaped and that judgment must stand.
      const input = "creds acme_Zx9Qm2Lp7Rt4Vw8s/so_Ke6Ng1Jd5Hf0Cu3Tb9 here";

      const { text, redactedCount } = redactSecretsInText({ text: input });

      expect(text).toContain("[SECRET]");
      expect(redactedCount).toBeGreaterThanOrEqual(1);
    });
  });
});
