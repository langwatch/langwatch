/**
 * Spec: specs/data-privacy/redaction-json-escapes.feature. The expected text is what the same
 * engine makes of the decoded string, so JSON text and plain text cannot drift apart.
 */
import { describe, expect, it, vi } from "vitest";

import { redactStringNative } from "../contentRedaction.ts";
import {
  compilePiiExceptPatterns,
  findEssentialPii,
  redactEssentialPiiInText,
} from "../essentialPii.ts";
import { TextScan } from "../jsonEscapes.ts";
import { ESSENTIAL_PII_ENTITIES, NATIONAL_ID_PII_ENTITIES } from "../piiEntities.ts";
import { BUILTIN_SECRET_RULES, detectSecretsInText, redactSecretsInText } from "../secrets.ts";
import { redactReportText } from "../sessionReport.ts";

/** Each escape a JSON string can hold, as written. */
const ESCAPES = [
  String.raw`\n`,
  String.raw`\t`,
  String.raw`\r`,
  String.raw`\"`,
  String.raw`\\`,
  String.raw`\/`,
  String.raw`\b`,
  String.raw`\f`,
  String.raw`\u000a`,
  String.raw`\u003c`,
  String.raw`\u003C`,
  String.raw`\u00e9 `,
];
const LINE_BREAKS = [String.raw`\n`, String.raw`\t`, String.raw`\r`, String.raw`\u000a`];

/** Entity, the words that introduce the value, and the value. */
const PERSONAL_DATA: [string, string, string][] = [
  ["EMAIL_ADDRESS", "contact", "test@example.com"],
  ["PHONE_NUMBER", "call", "+31 6 12345678"],
  ["PHONE_NUMBER", "call", "(415) 555-2671"],
  ["IP_ADDRESS", "from", "192.168.0.1"],
  ["IP_ADDRESS", "from", "2001:db8:85a3:0:0:8a2e:370:7334"],
  ["CREDIT_CARD", "card", "4111111111111111"],
  ["IBAN_CODE", "iban", "DE89370400440532013000"],
  ["CRYPTO", "wallet", `0x${"ab12".repeat(10)}`],
  ["CRYPTO", "wallet", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"],
  ["US_SSN", "ssn", "536-22-1234"],
  ["US_SSN", "ssn", "536221234"],
  ["US_ITIN", "itin", "912-70-1234"],
  ["US_PASSPORT", "passport", "C12345678"],
  ["US_BANK_NUMBER", "account number", "12345678901"],
  ["US_DRIVER_LICENSE", "driver", "D1234567"],
  ["MEDICAL_LICENSE", "dea", "AB1234567"],
  ["UK_NHS", "nhs", "943 476 5919"],
  ["SG_NRIC_FIN", "nric", "F3865216T"],
  ["AU_ABN", "abn", "51 824 753 556"],
  ["AU_TFN", "tfn", "123 456 782"],
  ["IN_PAN", "pan", "ABCDE1234F"],
  ["IN_AADHAAR", "aadhaar", "2341 2341 2346"],
  ["BR_CPF", "cpf", "529.982.247-25"],
  ["AR_CUIT", "id", "27-94078161-8"],
  ["CL_RUT", "id", "5.927.773-1"],
  ["MX_CURP", "id", "IYGB500713HTLWXL68"],
  ["MX_RFC", "id", "UYNB870531540"],
  ["CA_SIN", "id", "736-320-045"],
  ["BR_PIS", "id", "955.48499.60-4"],
  ["ES_NIF", "id", "69631780Q"],
  ["ES_NIE", "id", "Y0748190Z"],
  ["PT_CC", "id", "91739982 9 IJ9"],
  ["FR_NIR", "id", "2 68 03 24 090 741 93"],
  ["FR_NIF", "id", "39 22 731 619 261"],
  ["NL_BSN", "id", "4197.00.407"],
  ["BE_NRN", "id", "68.12.24-804.85"],
  ["PL_PESEL", "id", "79032641910"],
  ["PL_NIP", "id", "035-441-14-85"],
  ["SE_PERSONNUMMER", "id", "720815-2087"],
  ["NO_FNR", "id", "011114 99205"],
  ["FI_PERSONAL_IDENTITY_CODE", "id", "141294-611N"],
  ["IS_KENNITALA", "id", "020177-9269"],
  ["EE_LT_PERSONAL_CODE", "id", "41801157055"],
  ["LV_PERSONAL_CODE", "id", "180107-12091"],
  ["CZ_SK_BIRTH_NUMBER", "id", "065217/9341"],
  ["RO_CNP", "id", "6250913128785"],
  ["SI_EMSO", "id", "2109941506541"],
  ["RS_JMBG", "id", "0611950948522"],
  ["IT_FISCAL_CODE", "id", "UUEJJQ53S68R411P"],
  ["IE_PPS", "id", "0101693IA"],
  ["UK_NINO", "id", "SX 08 50 75 D"],
  ["CH_AHV", "id", "756.0805.8391.97"],
  ["CN_RIC", "id", "444413195501282707"],
  ["HK_HKID", "id", "D710726(A)"],
  ["TW_NATIONAL_ID", "id", "G147684674"],
  ["KR_RRN", "id", "050717-4953741"],
  ["MY_NRIC", "id", "760729-74-2881"],
  ["TH_TNIN", "id", "3-5551-00484-60-8"],
  ["PK_CNIC", "id", "35073-4908942-4"],
  ["LK_NIC", "id", "851234567V"],
  ["JP_MY_NUMBER", "id", "0942 7840 1701"],
  ["TR_TCKN", "id", "11484562540"],
  ["AE_EMIRATES_ID", "id", "784-1951-4922901-5"],
  ["ZA_ID", "id", "7004122714145"],
  ["RU_SNILS", "id", "858-213-965 39"],
];

// Assembled at run time, so no complete credential stands in this file.
const BODY = "aB3dEf7gHi2jKlMnOpQrStUvWx0123456789xYzAbCdEfGh";
const HEX = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
const armour = (edge: "BEGIN" | "END") => `${"-".repeat(5)}${edge} PRIVATE KEY${"-".repeat(5)}`;

/** Built-in rule and a value it finds on its own. */
const CREDENTIALS: [string, string][] = [
  ["pem_private_key", `${armour("BEGIN")}\nMIIabc\n${armour("END")}`],
  ["putty_private_key", "PuTTY-User-Key-File-3: ssh-rsa\nPrivate-Lines: 8\nAAAABBBB\n\n"],
  ["kubeconfig_client_credentials", `client-key-data: ${BODY.slice(0, 44)}`],
  ["aws_access_key_id", `AKIA${"IOSFODNN7EXAMPLE"}`],
  ["github_token", `ghp_${"a".repeat(36)}`],
  ["provider_api_key", `sk-proj-${BODY.slice(0, 40)}`],
  ["stripe_secret_key", `sk_live_${"a".repeat(24)}`],
  ["slack_token", `xoxb-${"1".repeat(20)}`],
  ["google_api_key", `AIza${"A".repeat(35)}`],
  ["vendor_api_key", `glpat-${"a".repeat(24)}`],
  ["jwt", `eyJ${"hbGciOiJIUzI1NiJ9"}.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456`],
  ["url_credentials", "postgres://app:hunter2@db.internal:5432/langwatch"],
  ["bearer_token", `Bearer ${"a".repeat(32)}`],
  ["authorization_scheme_token", `Authorization: Token ${"a".repeat(32)}`],
  ["basic_auth_credentials", `Basic ${"dXNlcjpwYXNzd29yZDEyMw"}==`],
  ["prefixed_hex_api_key", `acme_live_${HEX}`],
  ["shaped_api_key", `acme_${BODY.slice(0, 40)}`],
  ["sensitive_assignment", "password: Tr0ub4dor&3xKq9Lm"],
];

const pii = (text: string) => redactEssentialPiiInText({ text }).text;
const secrets = (text: string) => redactSecretsInText({ text }).text;
const asWritten = (value: string) => JSON.stringify(value).slice(1, -1);

/** The JSON text of one message whose content has the escape on both sides of the value. */
const message = ({ intro, escape, value }: { intro: string; escape: string; value: string }) =>
  `{"role":"user","content":"${intro}${escape}${asWritten(value)}${escape}thanks"}`;

/** Quotes that each open one level deeper, five more characters a level, up to a length. */
function nestedQuotes(length: number): string {
  const levels: string[] = ['"', '\\"'];
  for (let total = 0, inner = "u0022"; total < length; inner = `u005c${inner}`) {
    levels.push(`\\\\${inner}`);
    total += inner.length + 2;
  }
  return levels.join("");
}

/** Four times the text takes four times as long when work is linear, sixteen when quadratic. */
const MOST_TIMES_SLOWER = 8;
/** Far above what any machine needs, so only a runaway fails on it. */
const RUNAWAY = { timeout: 60_000 };

/**
 * How many times longer the full text takes than a quarter of it, in processor time, so that a
 * slow or busy machine gives the same answer. A noisy result is measured again, at most five
 * times. Under 25 ms for the quarter is too short to compare and counts as 25 ms.
 */
function timesSlower({
  textOf,
  redact,
}: {
  textOf: (share: number) => string;
  redact: (text: string) => void;
}): number {
  const timeOf = (share: number): number => {
    const text = textOf(share);
    const startedAt = process.cpuUsage();
    redact(text);
    const { user, system } = process.cpuUsage(startedAt);
    return (user + system) / 1_000;
  };
  timeOf(1 / 4);
  let quarter = Infinity;
  let full = Infinity;
  for (let round = 0; round < 5; round++) {
    quarter = Math.min(quarter, timeOf(1 / 4));
    full = Math.min(full, timeOf(1));
    if (full / Math.max(quarter, 25) < MOST_TIMES_SLOWER) break;
  }
  return full / Math.max(quarter, 25);
}

/** A made-up key that ends in a digit. */
const KEY = `${"xWeQJKUFkrW5"}JNVZmDG6`;

const GITHUB = `ghp_${"a1B2c3D4e5F6".repeat(3)}`;

/** The built-in passes over JSON text, with one custom secret pattern. */
const redactSecretsAndPii = ({
  content,
  pattern,
  compiledPiiExceptions,
}: {
  content: string;
  pattern: RegExp;
  compiledPiiExceptions?: RegExp[];
}) =>
  redactStringNative({
    text: JSON.stringify({ content }),
    policy: {
      pii: { level: "essential", entities: [], exceptPatterns: [] },
      secrets: { enabled: true, customPatterns: [] },
    },
    compiledSecretPatterns: [pattern],
    compiledPiiExceptions,
  });

/** Whether a marker stands in place of the value, or of part of it. */
const isGone = ({ text, value }: { text: string; value: string }) =>
  !text.includes(value) && /\[[A-Z_]+\]/.test(text);

/** Where redacting the JSON text and redacting its decoded content disagree on what to mask. */
function disagreements({
  samples,
  redact,
  isRedacted,
}: {
  samples: { name: string; intro: string; value: string }[];
  redact: (text: string) => string;
  isRedacted: (sample: { text: string; value: string }) => boolean;
}): string[] {
  const found: string[] = [];
  for (const { name, intro, value } of samples) {
    for (const escape of ESCAPES) {
      const sent = message({ intro, escape, value });
      const { content } = JSON.parse(sent);
      const expected = redact(content);
      if (LINE_BREAKS.includes(escape) && !isRedacted({ text: expected, value })) {
        found.push(`${name} kept ${escape}`);
      }
      // The text as sent, scanned without decoding, may hide more, and what it hides stays hidden.
      const isGoneAsSent = isGone({ text: redact(sent.replaceAll('"', "'")), value });
      const isAsExpected = (text: string) =>
        text === expected || (isGoneAsSent && isGone({ text, value }));
      const { content: redacted } = JSON.parse(redact(sent));
      if (!isAsExpected(redacted)) found.push(`${name} ${escape}`);
      const nested = JSON.stringify([{ function: { name: "send", arguments: sent } }]);
      const [call] = JSON.parse(redact(nested));
      const { content: nestedRedacted } = JSON.parse(call.function.arguments);
      if (!isAsExpected(nestedRedacted)) found.push(`${name} nested ${escape}`);
    }
  }
  return found;
}

describe("redaction of JSON text", () => {
  describe("given each identifier after each escape", () => {
    it("has a sample of every entity the engine knows", () => {
      const sampled = new Set(PERSONAL_DATA.map(([entity]) => entity));
      const known = [...ESSENTIAL_PII_ENTITIES, ...NATIONAL_ID_PII_ENTITIES];

      expect(known.filter((entity) => !sampled.has(entity))).toEqual([]);
    });

    /** @scenario "Every kind of personal data is redacted after any JSON escape" */
    /** @scenario "Values in JSON nested inside a JSON string are redacted" */
    it("redacts it as in the decoded text, at both nesting levels", () => {
      const samples = PERSONAL_DATA.map(([name, intro, value]) => ({ name, intro, value }));

      expect(disagreements({ samples, redact: pii, isRedacted: isGone })).toEqual([]);
    });
  });

  describe("given each credential after each escape", () => {
    it("has a sample of every built-in rule", () => {
      const sampled = CREDENTIALS.map(([rule]) => rule);

      expect(BUILTIN_SECRET_RULES.map(({ id }) => id).toSorted()).toEqual(sampled.toSorted());
    });

    /** @scenario "Every kind of credential is redacted after any JSON escape" */
    it("redacts it as in the decoded text, at both nesting levels", () => {
      const samples = CREDENTIALS.map(([name, value]) => ({ name, intro: "use", value }));

      expect(disagreements({ samples, redact: secrets, isRedacted: isGone })).toEqual([]);
    });

    /** @scenario "A backslash that is ordinary text does not hide a credential" */
    it.each(["re_", "npm_", "ntn_", "r8_"])("redacts %s after an ordinary backslash", (prefix) => {
      const sent = JSON.stringify({ content: `\\${prefix}${"a".repeat(36)}` });

      expect(JSON.parse(secrets(sent)).content).toBe("\\[SECRET]");
      expect(detectSecretsInText({ text: sent })).toHaveLength(1);
    });

    /** @scenario "A backslash that is ordinary text does not hide a credential" */
    it.each(["re_", "npm_", "ntn_", "r8_"])("redacts %s after a backslash in quotes", (prefix) => {
      const token = `${prefix}${"a".repeat(36)}`;
      const sent = JSON.stringify({ content: `use "\\${token}" here` });

      expect(secrets(sent)).not.toContain(token.slice(1));
      expect(JSON.parse(secrets(sent)).content).toBe('use "[SECRET]" here');
      expect(secrets(`use "\\${token}" here`)).toBe('use "[SECRET]" here');
      expect(detectSecretsInText({ text: sent })).toHaveLength(1);
    });

    /** @scenario "A backslash that is ordinary text does not hide a credential" */
    it.each(["re_", "npm_", "ntn_", "r8_"])(
      "redacts %s in a path that parses as JSON",
      (prefix) => {
        const token = `${prefix}${"a".repeat(36)}`;
        const path = `C:\\${token}`;

        for (const content of [`"${path}"`, `["${path}"]`, `{"path":"${path}"}`]) {
          const sent = JSON.stringify({ content });

          expect(JSON.parse(secrets(sent)).content).not.toContain(token.slice(1));
          expect(detectSecretsInText({ text: sent })).toHaveLength(1);
        }
      },
    );

    it("redacts a whole address after a backslash in a quoted value", () => {
      const sent = JSON.stringify({ content: String.raw`"CORP\tom@example.com"` });

      expect(JSON.parse(pii(sent)).content).toBe('"CORP[EMAIL_ADDRESS]"');
    });

    it("keeps JSON inside a log line valid", () => {
      const line = String.raw`INFO sent {"content":"Hi\nada@example.com\nBye"} in 3 ms`;
      const body = /\{.*\}/.exec(pii(line))?.[0] ?? "";

      expect(JSON.parse(body).content).toContain("[EMAIL_ADDRESS]\nBye");
    });

    it("applies a custom pattern written for the text as sent", () => {
      const sent = JSON.stringify({ arguments: JSON.stringify({ pin: "x81-22" }) });
      const { text } = redactSecretsInText({
        text: sent,
        customPatterns: [/(?<=pin\\":\\")[a-z\d-]+/g],
      });

      expect(JSON.parse(JSON.parse(text).arguments)).toEqual({ pin: "[SECRET]" });
    });

    it("applies a custom pattern without the global flag once", () => {
      const { text, redactedCount } = redactSecretsInText({
        text: '{"content":"ACME-1 ACME-2"}',
        customPatterns: [/ACME-\d+/],
      });

      expect(text).toBe('{"content":"[SECRET] ACME-2"}');
      expect(redactedCount).toBe(1);
      const escaped = redactSecretsInText({
        text: String.raw`{"content":"x\nACME-1 ACME-2"}`,
        customPatterns: [/ACME-\d+/],
      });
      expect(escaped).toEqual({
        text: String.raw`{"content":"x\n[SECRET] ACME-2"}`,
        redactedCount: 1,
      });
    });

    it("keeps the one match a pattern without the global flag has in the text as sent", () => {
      const { text } = redactSecretsInText({
        text: String.raw`{"content":"x\nACME-1 ACME-2"}`,
        customPatterns: [/\bACME-\d+/],
      });

      expect(text).toBe(String.raw`{"content":"x\n[SECRET] [SECRET]"}`);
    });

    it("does not match a marker it just wrote", () => {
      const customPatterns = [/\b[A-Z0-9]{6}\b/g];
      const text = String.raw`say "C:\temp" pnr ABCDEF ok`;

      expect(redactSecretsInText({ text, customPatterns })).toEqual({
        text: String.raw`say "C:\temp" pnr [SECRET] ok`,
        redactedCount: 1,
      });
    });

    it("merges matches that fall in the same escape", () => {
      const { text } = redactSecretsInText({
        text: String.raw`INFO "\u0061private"`,
        customPatterns: [/u|\d+private/g],
      });

      expect(text).toBe('INFO "[SECRET]"');
    });

    it("scans the text as sent before any other reading changed it", () => {
      const { text } = redactSecretsInText({
        text: String.raw`{"content":"ACME\nprivate"}`,
        customPatterns: [/ACME|(?<=ACME\\n)private/g],
      });

      expect(text).toBe(String.raw`{"content":"[SECRET]\n[SECRET]"}`);
    });

    it("replaces a long number matched digit by digit with one marker, quickly", RUNAWAY, () => {
      const textOf = (share: number) => `{"n":${"7".repeat(200_000 * share)}}`;
      const redact = (text: string) => redactSecretsInText({ text, customPatterns: [/7/g] });

      expect(redact(textOf(1)).text).toBe('{"n":"[SECRET]"}');
      expect(timesSlower({ textOf, redact })).toBeLessThan(MOST_TIMES_SLOWER);
    });

    it("redacts what a custom pattern finds after a line break", () => {
      const text = String.raw`{"content":"code\nACME-12345\nthanks"}`;
      const { text: redacted } = redactSecretsInText({
        text,
        customPatterns: [/\bACME-\d+.*/g],
      });

      expect(redacted).toBe(String.raw`{"content":"code\n[SECRET]\nthanks"}`);
    });
  });

  describe("given an address between escaped angle brackets", () => {
    /** @scenario "An address between escaped angle brackets keeps the brackets" */
    it("replaces the address only", () => {
      const sent = String.raw`[{"role":"user","content":"I am Ada \u003cada@example.com\u003e.\n\nHi"}]`;

      expect(pii(sent)).toBe(
        String.raw`[{"role":"user","content":"I am Ada \u003c[EMAIL_ADDRESS]\u003e.\n\nHi"}]`,
      );
    });
  });

  describe("given a value written as a JSON number", () => {
    /** @scenario "A number redacted in JSON becomes a quoted marker" */
    it("replaces the number by a quoted marker", () => {
      expect(pii('{"card": 4111111111111111, "n": 3}')).toBe('{"card": "[CREDIT_CARD]", "n": 3}');
    });

    it("escapes the quotes for the nesting level", () => {
      const sent = JSON.stringify({ arguments: '{"card":4111111111111111}' });

      expect(JSON.parse(JSON.parse(pii(sent)).arguments)).toEqual({ card: "[CREDIT_CARD]" });
    });

    it("replaces true, false and null the same way", () => {
      const { text } = redactSecretsInText({
        text: '{"flag":true,"n":null}',
        customPatterns: [/true|null/g],
      });

      expect(text).toBe('{"flag":"[SECRET]","n":"[SECRET]"}');
    });

    it("replaces a number whose digits the outer string escapes", () => {
      const digits = Array.from("4111111111111111", (digit) => `\\u003${digit}`).join("");
      const redacted = pii(`{"arguments":"{\\"card\\":${digits}}"}`);

      expect(JSON.parse(JSON.parse(redacted).arguments)).toEqual({ card: "[CREDIT_CARD]" });
    });

    it("keeps code that only names the armour of a key", () => {
      const code = `pem.replace("${armour("BEGIN")}", "").replace("${armour("END")}", "")`;

      expect(secrets(code)).toBe(`pem.replace("[SECRET]", "").replace("${armour("END")}", "")`);
    });

    it("keeps the punctuation when a match runs over several strings", () => {
      const sent = JSON.stringify([armour("BEGIN"), BODY, armour("END"), "tail"]);
      const redacted = redactSecretsInText({ text: sent }).text;

      expect(JSON.parse(redacted)).toHaveLength(4);
      expect(JSON.parse(redacted)[3]).toBe("tail");
      for (const part of [armour("BEGIN"), BODY, armour("END")]) {
        expect(redacted).not.toContain(part);
      }
    });
  });

  describe("given JSON text that does not parse", () => {
    /** @scenario "Cut-off JSON text is still read" */
    it.each([
      [String.raw`{"content":"call\n+31 6 12345678`, String.raw`{"content":"call\n[PHONE_NUMBER]`],
      [String.raw`call\n+31 6 12345678\"}","b":1`, String.raw`call\n[PHONE_NUMBER]\"}","b":1`],
      [
        String.raw`5" pipe, body {"content":"call\n+31 6 12345678"}`,
        String.raw`5" pipe, body {"content":"call\n[PHONE_NUMBER]"}`,
      ],
    ])("redacts the number in %s", (sent, expected) => {
      expect(pii(sent)).toBe(expected);
    });
  });

  describe("given text that is not JSON", () => {
    /** @scenario "Text that is not JSON is redacted as before" */
    it.each([
      ["mail test@example.com now", "mail [EMAIL_ADDRESS] now"],
      [String.raw`CORP\nadia@example.com signed in`, String.raw`CORP\[EMAIL_ADDRESS] signed in`],
      [String.raw`see C:\temp\new.txt for "notes"`, String.raw`see C:\temp\new.txt for "notes"`],
      ['she said "call 415-555-2671" twice', 'she said "call [PHONE_NUMBER]" twice'],
      [String.raw`{"user":"CORP\\tom@example.com"}`, String.raw`{"user":"CORP\\[EMAIL_ADDRESS]"}`],
      ["[INFO] card 4111111111111111 ok", "[INFO] card [CREDIT_CARD] ok"],
    ])("reads %s as written", (sent, expected) => {
      expect(pii(sent)).toBe(expected);
    });
  });

  describe("given an exception and an ordinary backslash before the address", () => {
    it("keeps the excepted address however the backslash is read", () => {
      const sent = JSON.stringify({ user: "CORP\\tom@example.com" });
      const exceptPatterns = [/^tom@example\.com$/];

      expect(redactEssentialPiiInText({ text: sent, exceptPatterns }).text).toBe(sent);
    });
  });

  describe("given a caller that asks for positions", () => {
    const sent = `{"a":"x\\n4111111111111111\\ny","b":"\\tAKIA${"IOSFODNN7EXAMPLE"}\\t"}`;

    /** @scenario "Reported positions point at the text as sent" */
    it("covers each value in the text as sent", () => {
      const [card] = findEssentialPii({ text: sent, entities: ["CREDIT_CARD"] });
      const [key] = detectSecretsInText({ text: sent });

      expect(sent.slice(card!.start, card!.end)).toBe("4111111111111111");
      expect(sent.slice(key!.start, key!.end)).toBe(`AKIA${"IOSFODNN7EXAMPLE"}`);
    });
  });

  describe("given a phone number before an escaped line break and a date", () => {
    const text = String.raw`{"contact":"Call +31 6 12345678\n2026-12-23 14:05 done"}`;
    const redacted = String.raw`{"contact":"Call [PHONE_NUMBER]\n2026-12-23 14:05 done"}`;

    /** @scenario "A value that decoding would hide is still redacted" */
    it.each([
      String.raw`credentials:\n  postgres_password: @`,
      String.raw`Token type: Bearer\nclient_secret: @`,
      String.raw`x\nre_${"b".repeat(36)}postgres://app:@@db.internal:5432/x`,
    ])("redacts the password in %s, nested too", (content) => {
      const password = `a8Kd0fLq2Zx7${"Vb5Nm3Rt9Yw1Pc6Hj4Gs"}`;
      const plain = `{"content":"${content.replace("@", password)}"}`;

      for (const sent of [plain, JSON.stringify({ arguments: plain })]) {
        expect(secrets(sent)).not.toContain(password);
        expect(redactReportText({ text: sent }).text).not.toContain(password);
        const reported = detectSecretsInText({ text: sent }).map(({ start, end }) =>
          sent.slice(start, end),
        );
        expect(reported.join(" ")).toContain(password);
      }
    });

    /** @scenario "Card numbers in a numbered list are redacted at ingest" */
    it("redacts the cards in a numbered list", () => {
      const cards = ["4111111111111111", "5500005555555559"];
      const sent = JSON.stringify([
        { role: "user", content: `Cards on file:\n1 ${cards[0]}\n2 ${cards[1]}` },
      ]);

      expect(findEssentialPii({ text: sent })).toHaveLength(2);
      for (const card of cards) expect(pii(sent)).not.toContain(card);
    });

    /** @scenario "A credential found by decoding does not hide a card number" */
    it("redacts a whole card that a credential match covers in part", () => {
      const card = "4111 1111 1111 1111";
      const content = `Payment credentials:\ncard_number=${card}`;
      const plain = JSON.stringify([{ role: "user", content }]);
      const policy = {
        pii: { level: "essential", entities: [], exceptPatterns: [] },
        secrets: { enabled: true, customPatterns: [] },
      } as const;

      for (const sent of [plain, JSON.stringify({ arguments: plain })]) {
        for (const { text: redacted } of [
          redactStringNative({ text: sent, policy }),
          redactReportText({ text: sent }),
        ]) {
          expect(redacted).not.toContain("1111");
          expect(redacted).toContain("Payment credentials:");
          expect(() => JSON.parse(redacted)).not.toThrow();
        }
      }
    });

    /** @scenario "A credential found by decoding takes a whole number" */
    it.each([
      [String.raw`Payment credentials:\nada@example.com020 339 3356 ok`, " ok"],
      [String.raw`Payment credentials:\nada@example.com020 339 3356\u00e9`, "\u00e9"],
    ])("leaves no digits of a phone number that a credential match cuts: %s", (content, rest) => {
      const sent = `{"content":"${content}"}`;
      const policy = {
        pii: { level: "strict", entities: [], exceptPatterns: [] },
        secrets: { enabled: true, customPatterns: [] },
      } as const;

      const { text } = redactStringNative({ text: sent, policy });

      expect(JSON.parse(text)).toEqual({ content: `Payment credentials:\n[SECRET]${rest}` });
    });

    /** @scenario "A phone number split over a tab or a line break is masked whole" */
    it.each([
      [String.raw`phone: +31\t6 1234 5678\nend`, "phone: [PHONE_NUMBER]\nend"],
      [String.raw`phone: +31\n6 1234 5678\nend`, "phone: [PHONE_NUMBER]\nend"],
      [String.raw`tel +1\t415 555 0134\nend`, "tel [PHONE_NUMBER]\nend"],
      [String.raw`tel +1\r\n415 555 0134\nend`, "tel [PHONE_NUMBER]\nend"],
      [String.raw`x\n- +31 6\t0929 4397> ok`, "x\n- [PHONE_NUMBER]> ok"],
      [String.raw`Rows: 415 555 1891\t415\t555\t9812`, "Rows: [PHONE_NUMBER]\t415\t555\t9812"],
      [String.raw`Rows:\n6/(415) 555-1557-536-22-1234`, "Rows:\n6/(415) 555-1557-[US_SSN]"],
      [
        String.raw`api_key\u003d${"aB3dE5gH".repeat(3)}+QH87GaSG password: x`,
        "api_key=[SECRET] password: x",
      ],
    ])("masks the country code and the rest with the number: %s", (content, masked) => {
      const strict = {
        pii: { level: "strict", entities: [], exceptPatterns: [] },
        secrets: { enabled: true, customPatterns: [] },
      } as const;

      const { text } = redactStringNative({ text: `{"content":"${content}"}`, policy: strict });

      expect(JSON.parse(text)).toEqual({ content: masked });
    });

    /** @scenario "A labelled password that runs into the next line is masked with it" */
    it.each([
      [String.raw`password: hunter22abc\nghp_${"a".repeat(36)}:Zk41vQm9xTr7`, "password: [SECRET]"],
      [
        String.raw`password: abc12\nghp_${"a".repeat(36)}:Zk41vQm9xTr7\nend`,
        "password: [SECRET]\nend",
      ],
      [String.raw`pwd=hunter22\nada@example.com:Zk41vQm9 ok`, "pwd=[SECRET] ok"],
      [String.raw`pwd=hunter22\r\nada@example.com:Zk41vQm9 ok`, "pwd=[SECRET] ok"],
      ["pwd=hunter22\\u000aada@example.com:two\\u000aend", "pwd=[SECRET]\nend"],
      ["pwd=hunter22\\nada@example.com:two\\u0020end", "pwd=[SECRET] end"],
      ["pwd=hunter22\\u000aada@example.com:Zk41vQm9 ok", "pwd=[SECRET] ok"],
      [String.raw`pwd=hunter22\nada@example.com#020 388 5932 ok`, "pwd=[SECRET] ok"],
      [String.raw`pwd=hunter22\nada@example.com(+1 415 555 3812 ok`, "pwd=[SECRET] ok"],
      [
        String.raw`password: hunter22\n10.0.0.1:443\n1200 500 rows`,
        "password: [SECRET]\n1200 500 rows",
      ],
      [String.raw`pwd=hunter22\nada@example.com:two\u3000end`, "pwd=[SECRET]\u3000end"],
      [String.raw`pwd=hunter22\nada@example.com:two\u2028end`, "pwd=[SECRET]\u2028end"],
      [String.raw`pwd=hunter22\nada@example.com:two\u2020more ok`, "pwd=[SECRET] ok"],
      [String.raw`pwd=hunter22\nada@example.com:one1 1200 500`, "pwd=[SECRET] 1200 500"],
      [
        String.raw`password: hunter22\nada@example.com:one1\nAda@example.com:two2`,
        "password: [SECRET]",
      ],
      [
        String.raw`password: hunter22\nada@example.com\nend`,
        "password: hunter22\n[EMAIL_ADDRESS]\nend",
      ],
      [String.raw`secret: none\n[WARN] ada@example.com`, "secret: none\n[WARN] [EMAIL_ADDRESS]"],
      [
        String.raw`password: \"hunter22\"\nghp_${"a".repeat(36)}:Zk41`,
        'password: "hunter22"\n[SECRET]:Zk41',
      ],
    ])("masks what follows the value on the next line: %s", (content, masked) => {
      const strict = {
        pii: { level: "strict", entities: [], exceptPatterns: [] },
        secrets: { enabled: true, customPatterns: [] },
      } as const;

      const { text } = redactStringNative({ text: `{"content":"${content}"}`, policy: strict });

      expect(JSON.parse(text)).toEqual({ content: masked });
    });

    /** @scenario "Strict redaction keeps the numbers beside a masked value" */
    it.each([
      ["Done.\nClient 10.0.0.1 200 1234 GET /a", "Done.\nClient [IP_ADDRESS] 200 1234 GET /a"],
      ["Orders\n1001\t4111 1111 1111 1111\t250.00", "Orders\n1001\t[CREDIT_CARD]\t250.00"],
      ["x\nSSN 536-22-1234 2026-12-23 10:11:12", "x\nSSN [US_SSN] 2026-12-23 10:11:12"],
      ["x\n129-96-4835 4342 0628 2760 8646, 2026", "x\n[US_SSN], 2026"],
      ["x\ncall 020 388 5932\t250 100", "x\ncall [PHONE_NUMBER]\t250 100"],
      ["x\n529.982.247-25 2026 100", "x\n[BR_CPF] 2026 100"],
      ["Phone\t415-555-7136; 415-555-9887 ok", "Phone\t[PHONE_NUMBER]; 415-555-9887 ok"],
      ["Ada, 415-555-2671, 94107\n1001 2500 rows", "Ada, [PHONE_NUMBER]\n1001 2500 rows"],
      ["Ada\n415-555-2671, 12 100 2500 ok", "Ada\n[PHONE_NUMBER], 12 100 2500 ok"],
      ["x\napi_key=ada@example.com#020 768 4490 ok", "x\napi_key=[SECRET] ok"],
      ["x\napi_key=ada@example.com:+31 6 7135 0584 8A7f", "x\napi_key=[SECRET] 8A7f"],
      ["x\ncall +31 6 2471 8847; 5VHb ok", "x\ncall [PHONE_NUMBER]; 5VHb ok"],
      [`x\napi_key=${"hunterbDt"}HCwve9157\n887122 rows`, "x\napi_key=[SECRET]\n887122 rows"],
      ["x\n+1\t415 555 0134\t1200 ok", "x\n[PHONE_NUMBER]\t1200 ok"],
      ["x\n415-555-2671 x1234 ok", "x\n[PHONE_NUMBER] ok"],
      ["x\n415-555-2671; 94107 ok", "x\n[PHONE_NUMBER]; 94107 ok"],
      [
        "x\npostgres://app:hunter22@host.example.com",
        "x\npostgres://app:[SECRET]@host.example.com",
      ],
      ["x\n+31-10.0.0.1-ok", "x\n+31-[IP_ADDRESS]-ok"],
      ["52278 4066-8044-6025-8534 27\nend", "52278 [CREDIT_CARD] 27\nend"],
      ["x\n2251 5367 6310 3734 8925", "x\n2251 [CREDIT_CARD]"],
      ["(415) 555-9736\t464\n", "[PHONE_NUMBER]\t464\n"],
      [
        "415-555-2671, 94107\n415-555-2672, 94108\n415-555-2673, 94109\nend",
        "[PHONE_NUMBER]\n[PHONE_NUMBER], 94108\n[PHONE_NUMBER], 94109\nend",
      ],
      ["Phone\n415-555-7136, 020 388 5932, 12", "Phone\n[PHONE_NUMBER], [PHONE_NUMBER], 12"],
    ])("masks the value and nothing beside it: %j", (content, masked) => {
      const strict = {
        pii: { level: "strict", entities: [], exceptPatterns: [] },
        secrets: { enabled: true, customPatterns: [] },
      } as const;

      const { text } = redactStringNative({ text: JSON.stringify({ content }), policy: strict });

      expect(JSON.parse(text)).toEqual({ content: masked });
    });

    /** @scenario "A credential found by decoding takes a whole IBAN" */
    it.each([
      ["x\nDE89\t3704\t0044\t0532\t0130\t00 end", "x\n[IBAN_CODE] end"],
      ["x\nNL91\tABNA\t0417\t1643\t00 end", "x\n[IBAN_CODE] end"],
      ["x\nNL91\tABNA\t0417\t1643\t01 end", "x\n[SECRET]\tABNA\t0417\t1643\t01 end"],
      ["x\nDE89\tonly\tfour\tword\there end", "x\n[SECRET]\tonly\tfour\tword\there end"],
    ])("widens a match that ends inside a real IBAN only: %j", (content, masked) => {
      const { text } = redactStringNative({
        text: JSON.stringify({ content }),
        policy: {
          pii: { level: "strict", entities: [], exceptPatterns: [] },
          secrets: { enabled: true, customPatterns: [] },
        },
        compiledSecretPatterns: [/\b(?:DE|NL)\d{2}\b/g],
      });

      expect(JSON.parse(text)).toEqual({ content: masked });
    });

    /** @scenario "A credential found by decoding takes a whole number" */
    it.each([
      ["x\n7148\n355344\nrows", /\b\d{4}\b/g, "x\n[SECRET]\n355344\nrows"],
      ["x\nPK36\tSCBL\t0000\t0011\t2345\t6702 END", /\bPK\d{2}\b/g, "x\n[IBAN_CODE] END"],
      ["x\nNL91-ABNA-0417-1643-00 ok", /\b[A-Z]{2}\d{2}\b/g, "x\n[IBAN_CODE] ok"],
      ["x\n312 743 0071\t1200 ok", /\b312\b/g, "x\n[PHONE_NUMBER]\t1200 ok"],
      ["x\n020 373 0704 ok", /\b\d{3}\b/g, "x\n[PHONE_NUMBER] ok"],
      ["x\n567-41-1743 end", /\b\d{3}\b/g, "x\n[US_SSN] end"],
      ["x\n4111111111111111\tok", /\b\d{6}/g, "x\n[CREDIT_CARD]\tok"],
      ["x\n4111\t1111\t1111\t1111#ok", /\b\d{4}\b/g, "x\n[CREDIT_CARD]#ok"],
      ["x\n4111\t1111\t1111\t1111 ok", /\bid\b/g, "x\n4111\t1111\t1111\t1111 ok"],
    ])(
      "masks the number that a custom pattern cuts, and no other: %j %s",
      (content, pattern, masked) => {
        const { text } = redactStringNative({
          text: JSON.stringify({ content }),
          policy: {
            pii: { level: "strict", entities: [], exceptPatterns: [] },
            secrets: { enabled: true, customPatterns: [] },
          },
          compiledSecretPatterns: [pattern],
        });

        expect(JSON.parse(text)).toEqual({ content: masked });
      },
    );

    /** @scenario "A labelled password that runs into the next line is masked with it" */
    it("counts a joined password whose masked value was sent as a marker", () => {
      const policy = {
        pii: { level: "strict", entities: [], exceptPatterns: [] },
        secrets: { enabled: true, customPatterns: [] },
      } as const;

      const { text, redactedCount } = redactStringNative({
        text: String.raw`{"content":"password: hunter22\n[EMAIL_ADDRESS]:second"}`,
        policy,
      });

      expect(JSON.parse(text)).toEqual({ content: "password: [SECRET]" });
      expect(redactedCount).toBe(1);
    });

    /** @scenario "Long JSON text is redacted in time that grows with its length" */
    it.each(["\\", '\\"', ":", " ", ",", "[", "\\n", "\\n[EMAIL_ADDRESS]x", "secret=\\\\"])(
      "reads a labelled password with a long run of %s in time",
      RUNAWAY,
      (run) => {
        const policy = {
          pii: { level: "strict", entities: [], exceptPatterns: [] },
          secrets: { enabled: true, customPatterns: [] },
        } as const;
        const marker = String.raw`\n[EMAIL_ADDRESS]`;
        const redact = (long: string) => {
          for (const content of [
            `password${long}: hunter22${marker}:x`,
            `password: h${long}x${marker}:x`,
            `password: hunter22${marker}${long}x`,
          ]) {
            redactStringNative({ text: `{"content":"${content}"}`, policy });
          }
        };
        const textOf = (share: number) => run.repeat(Math.ceil((40_000 * share) / run.length));

        expect(timesSlower({ textOf, redact })).toBeLessThan(MOST_TIMES_SLOWER);
      },
    );

    /** @scenario "A labelled password that runs into the next line is masked with it" */
    it.each([
      ["JSON that was cut off", '{"content":"', ""],
      ["a log line", 'INFO body={"content":"', ' end"} status=200'],
    ])("masks a password, a key and its secret in %s", (_, before, after) => {
      const strict = {
        pii: { level: "strict", entities: [], exceptPatterns: [] },
        secrets: { enabled: true, customPatterns: [] },
      } as const;
      const key = `ghp_${"a".repeat(36)}`;
      const sent = String.raw`${before}password: hunter22abc\n${key}:Zk41vQm9xTr7${after}`;

      const { text } = redactStringNative({ text: sent, policy: strict });

      expect(text).toBe(`${before}password: [SECRET]${after}`);
    });

    /** @scenario "A value that decoding would hide is still redacted" */
    it.each([
      [`x\napi_key=${KEY} 415 555 0143 ok`, "x\napi_key=[SECRET] [PHONE_NUMBER] ok"],
      [`x\n4197.00.407/ghp_${"aB3".repeat(12)} ok`, "x\n[NL_BSN]/[SECRET] ok"],
      [`x\n4197.00.407(ghp_${"aB3".repeat(12)} ok`, "x\n[NL_BSN]([SECRET] ok"],
      [`x\napi_key=${KEY}-020 388 5932 ok`, "x\napi_key=[SECRET] ok"],
      [`x\nBearer ${KEY.repeat(2)}K020 388 5932 ok`, "x\nBearer [SECRET] ok"],
      ["x\n020 388 5932-ada.b@example.org ok", "x\n[PHONE_NUMBER] ok"],
    ])("masks a number beside a credential or an address: %j", (content, masked) => {
      const { text } = redactStringNative({
        text: JSON.stringify({ content }),
        policy: {
          pii: { level: "strict", entities: [], exceptPatterns: [] },
          secrets: { enabled: true, customPatterns: [] },
        },
      });

      expect(JSON.parse(text)).toEqual({ content: masked });
    });

    /** @scenario "A value that decoding would hide is still redacted" */
    it.each([
      ["x\n3782\t822463\t10005 ok", /\b3782\b/g, "x\n[CREDIT_CARD] ok"],
      ["x\n4111\r\n1111\r\n1111\r\n1111 ok", /\b4111\b/g, "x\n[CREDIT_CARD] ok"],
      ["x\nNL91\nABNA\n0417\n1643\n00 ok", /\bNL91\b/g, "x\n[IBAN_CODE] ok"],
      ["x\n415 555 0143 ok", /\b0143\b/g, "x\n[PHONE_NUMBER] ok"],
      ["x\n020 388 5932KEYab ok", /\d{4}KEY\w+/g, "x\n[PHONE_NUMBER] ok"],
      ["x\nKEYab+7 912 345 67 89 ok", /KEY\w+\+\d/g, "x\n[SECRET] ok"],
      ["x\nKEYab9 4197.00.407 ok", /KEY\w+/g, "x\n[SECRET] [NL_BSN] ok"],
      ["x\n415 555 8414, 6 ok", /\b\d{3}\b/g, "x\n[PHONE_NUMBER], 6 ok"],
      ["x\n4815\t4523\t6096\t9943 ok", /t9943/g, "x\n[CREDIT_CARD] ok"],
      ["x\n+44 20 7946 0641)020 388 5061 ok", /\bid\b/g, "x\n+44 20 7946 [PHONE_NUMBER] ok"],
      ["x\n536-22-1234 ok", /\b\d{3}-/g, "x\n[US_SSN] ok"],
      ["x\nKEYab9q2001:db8:0:0:0:8a2e:370:2431 ok", /KEY\w+/g, "x\n[SECRET][IP_ADDRESS] ok"],
      ["x\nKEYab 0417 1643 00api ok", /KEY\w+/g, "x\n[SECRET] 0417 1643 00api ok"],
      ["x\nKEY-ssn 558221987 ok", /KEY-\w+/g, "x\n[SECRET] [US_SSN] ok"],
      ["x\nNL91\r\nABNA\r\n0417\r\n1643\r\n00 ok", /\bNL91\b/g, "x\n[IBAN_CODE] ok"],
      ["x\n4111 1111 1111 11112 ok", /\b4111\b/g, "x\n[SECRET] 1111 1111 11112 ok"],
    ])("masks all of a value that a custom pattern cuts: %j", (content, pattern, masked) => {
      const { text } = redactSecretsAndPii({ content, pattern });

      expect(JSON.parse(text)).toEqual({ content: masked });
    });

    /** @scenario "A value that decoding would hide is still redacted" */
    it("masks a wallet address right after an escape that is read both ways", () => {
      const wallet = `0x${"ab".repeat(20)}`;
      const text = `{"content":"wallet \\${wallet}"}`;

      expect(redactEssentialPiiInText({ text, entities: ["CRYPTO"] }).text).not.toContain(wallet);
    });

    /** @scenario "A value that decoding would hide is still redacted" */
    it.each([
      [String.raw`{"content":"wallet\u00200x${"ab".repeat(20)} ok"}`, "wallet [CRYPTO] ok"],
      [String.raw`{"content":"wallet \u0030x${"ab".repeat(20)} ok"}`, "wallet [CRYPTO] ok"],
      [String.raw`{"content":"x\n1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa ok"}`, "x\n[CRYPTO] ok"],
      [String.raw`{"content":"x\u00203J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy ok"}`, "x [CRYPTO] ok"],
    ])("masks a wallet address beside or behind an escape: %s", (text, masked) => {
      const redacted = redactEssentialPiiInText({ text }).text;

      expect(JSON.parse(redacted)).toEqual({ content: masked });
    });

    /** @scenario "Exceptions and the choice of data types hold in JSON text" */
    it.each([
      ["NL91-ABNA-0417-1643-00", "NL91.*"],
      ["NL91\nABNA\n0417\n1643\n00", "NL91.*"],
      ["4111 1111 1111 1111", "4111.*"],
      ["+31 6 12345678", String.raw`\+31.*`],
      ["415 555 0143", "415.*"],
      ["IBAN DE85 3231 0303 4606 5776 71 ok", "DE.*"],
      ["ada\t4111-1111-1111-1111\t12", "4111-.*"],
      ["ada\t+1 415 555 0143\t12", String.raw`\+1 415.*`],
    ])("keeps %j when an exception names it", (value, pattern) => {
      const text = JSON.stringify({ content: `x\n${value}\nend` });
      const exceptPatterns = compilePiiExceptPatterns([pattern]);

      expect(redactEssentialPiiInText({ text, exceptPatterns })).toEqual({
        text,
        redactedCount: 0,
      });
    });

    /** @scenario "A custom pattern that runs to the end of the line hides no other value" */
    it("masks what follows a custom pattern that runs to the end of the line", () => {
      const line = `key acme-12345678 for ada@example.com, 415 555 0134, token ${GITHUB} end`;
      const texts = [
        line,
        `${line} [WARN] end`,
        JSON.stringify({ content: `x\n${line}` }),
        JSON.stringify({ a: "acme-12345678", token: GITHUB, user: "bob" }),
      ];
      const policy = {
        pii: { level: "essential", entities: [], exceptPatterns: [] },
        secrets: { enabled: true, customPatterns: [] },
      } as const;
      const compiledSecretPatterns = [/acme-.*/g];
      const stored = texts.map(
        (text) => redactStringNative({ text, policy, compiledSecretPatterns }).text,
      );

      for (const text of stored) expect(text).not.toMatch(/12345678|ada@|415 555|ghp_/);
      for (const text of stored.slice(2)) expect(() => JSON.parse(text)).not.toThrow();
    });

    /** @scenario "Exceptions and the choice of data types hold in JSON text" */
    it.each([
      [`${GITHUB}:ops@acme.com`, "[SECRET]:ops@acme.com"],
      [`x\n${GITHUB}:ops@acme.com`, "x\n[SECRET]:ops@acme.com"],
    ])("stores %j with an exception for the company's own addresses", (content, stored) => {
      const { text } = redactStringNative({
        text: JSON.stringify({ content }),
        policy: {
          pii: { level: "essential", entities: [], exceptPatterns: [] },
          secrets: { enabled: true, customPatterns: [] },
        },
        compiledPiiExceptions: compilePiiExceptPatterns([String.raw`.*@acme\.com`]),
      });

      expect(JSON.parse(text)).toEqual({ content: stored });
    });

    /** @scenario "Text with nothing to redact is stored as sent" */
    it("keeps a count in groups of three at the start of a line", () => {
      const text = "380 081 729 591 bytes free";

      expect(redactEssentialPiiInText({ text })).toEqual({ text, redactedCount: 0 });
    });

    /** @scenario "A card number is left to an IBAN only when its country has such IBANs" */
    it.each([
      ["DE24 4111 1111 1111 1111 17", "DE24 4111 1111 1111 1111 17"],
      ["ZZ54 4111 1111 1111 1111 17", "ZZ54 [CREDIT_CARD] 17"],
      ["FR64 4111 1111 1111 1111 17", "FR64 [CREDIT_CARD] 17"],
      ["DE24-4111-1111-1111-1111-17", "DE24-4111-1111-1111-1111-17"],
      ["FR64-4111-1111-1111-1111-17", "FR64-[CREDIT_CARD]-17"],
    ])("stores an excepted %s as %s", (value, stored) => {
      const text = JSON.stringify({ content: `x\n${value}\nend` });
      const exceptPatterns = compilePiiExceptPatterns(["(DE|ZZ|FR).*"]);

      expect(JSON.parse(redactEssentialPiiInText({ text, exceptPatterns }).text)).toEqual({
        content: `x\n${stored}\nend`,
      });
      const withoutEscape = JSON.stringify({ content: value });
      expect(redactEssentialPiiInText({ text: withoutEscape, exceptPatterns }).text).toBe(
        withoutEscape,
      );
    });

    /** @scenario "A card number is left to an IBAN only when its country has such IBANs" */
    it.each(["ZZ54 4111 1111 1111 1111 17", "ZZ22 3704 0044 0532 0130 00"])(
      "redacts all of %s without an exception",
      (value) => {
        const text = JSON.stringify({ content: `x\n${value}\nend` });

        expect(JSON.parse(redactEssentialPiiInText({ text }).text)).toEqual({
          content: "x\n[IBAN_CODE]\nend",
        });
      },
    );

    /** @scenario "Exceptions and the choice of data types hold in JSON text" */
    it("keeps an excepted card number right after a key that ends in digits", () => {
      const { text } = redactStringNative({
        text: JSON.stringify({ content: `x\napi_key=${KEY.slice(0, -2)}83 4937243722817117"ok` }),
        policy: {
          pii: { level: "strict", entities: [], exceptPatterns: [] },
          secrets: { enabled: true, customPatterns: [] },
        },
        compiledPiiExceptions: compilePiiExceptPatterns([String.raw`4\d{3}.*`]),
      });

      expect(JSON.parse(text)).toEqual({ content: 'x\napi_key=[SECRET] 4937243722817117"ok' });
    });

    /** @scenario "Exceptions and the choice of data types hold in JSON text" */
    it.each([
      ["4111 1111 1111 1111", "CREDIT_CARD"],
      ["NL91-ABNA-0417-1643-00", "IBAN_CODE"],
      ["DE89370400440532013000", "IBAN_CODE"],
    ])("masks %s only when %s is chosen", (value, entity) => {
      const text = JSON.stringify({ content: `x\n${value}\nend` });

      expect(redactEssentialPiiInText({ text, entities: ["EMAIL_ADDRESS"] }).text).toBe(text);
      expect(redactEssentialPiiInText({ text, entities: [entity] }).text).toBe(
        JSON.stringify({ content: `x\n[${entity}]\nend` }),
      );
    });

    /** @scenario "Exceptions and the choice of data types hold in JSON text" */
    it("leaves an IBAN whose groups pass the card check when only cards are chosen", () => {
      const text = JSON.stringify({ content: "x\nIBAN DE85 3231 0303 4606 5776 71 ok" });

      expect(redactEssentialPiiInText({ text, entities: ["CREDIT_CARD"] }).text).toBe(text);
      expect(redactEssentialPiiInText({ text }).text).toBe(
        JSON.stringify({ content: "x\nIBAN [IBAN_CODE] ok" }),
      );
    });

    /** @scenario "Exceptions and the choice of data types hold in JSON text" */
    it.each([
      ["x\nNL91\tABNA\t0417\t1643\t00", "NL91 .*", "x\nNL91\tABNA\t[SECRET]\t[SECRET]\t00"],
      [
        "card 5555\t5555\t5555\t4444",
        "5555\t5555.*",
        "card [SECRET]\t[SECRET]\t[SECRET]\t[SECRET]",
      ],
    ])("keeps what a custom pattern leaves of an excepted value: %j", (content, except, masked) => {
      const compiledPiiExceptions = compilePiiExceptPatterns([except]);
      const { text } = redactSecretsAndPii({
        content,
        pattern: /\b\d{4}\b/g,
        compiledPiiExceptions,
      });

      expect(JSON.parse(text)).toEqual({ content: masked });
    });

    /** @scenario "A value that decoding would hide is still redacted" */
    it("masks the whole number when what is before it ends the match early", () => {
      const sent = String.raw`{"c":"x\n2) 529.982.247-25/020 388 5932\n7 +31 6 3422019`;

      expect(pii(sent)).toContain("]/[PHONE_NUMBER]");
      expect(pii(String.raw`{"c":"x\n020 388 5932 2026-12-23"}`)).toContain("2026-12-23");
    });

    /** @scenario "A value that decoding would hide is still redacted" */
    it("redacts it at ingest and in a session report", () => {
      expect(pii(text)).toBe(redacted);
      expect(redactReportText({ text }).text).toBe(redacted);
    });
  });

  describe("given a session report", () => {
    it("redacts JSON text inside a transcript string", () => {
      const sent = JSON.stringify({ a: "ip\n8.8.8.8\n", b: "Ada <ada@example.com>\n+14155552671" });
      const { text } = redactReportText({ text: sent });

      expect(JSON.parse(text)).toEqual({
        a: "ip\n[IP_ADDRESS]\n",
        b: "Ada <[EMAIL_ADDRESS]>\n[PHONE_NUMBER]",
      });
    });
  });

  describe("given the largest text the engine scans", () => {
    const fill = ({ chunk, share }: { chunk: string; share: number }) =>
      chunk.repeat(Math.floor((249_000 * share) / chunk.length));
    const redactingWith = (pattern: RegExp) => (text: string) =>
      redactStringNative({
        text,
        policy: {
          pii: { level: "strict", entities: [], exceptPatterns: [] },
          secrets: { enabled: true, customPatterns: [] },
        },
        compiledSecretPatterns: [pattern],
      });

    /** @scenario "Long JSON text is redacted in time that grows with its length" */
    it.each([
      ["escapes", '{"a":"', String.raw`line\n\"x\" \u003cb\u003e `, '"}'],
      ["backslashes", '{"a":"', "\\\\", '"}'],
      ["unclosed quotes", "", '"a\\n\n', ""],
      ["escaped quotes that open nothing", '"', '\\"', "\n"],
      ["numbers", "[", "4111111111111111,", "1]"],
      ["carriage returns", "", "\r", ""],
      ["line separators", "", "\u2028", ""],
      ["email addresses as names", '{"a":1', ',"ada@example.com":1', "}"],
    ])("finishes on %s", RUNAWAY, (_label, before, chunk, after) => {
      const textOf = (share: number) => `${before}${fill({ chunk, share })}${after}`;
      const redact = (text: string) => {
        pii(text);
        secrets(text);
      };

      expect(timesSlower({ textOf, redact })).toBeLessThan(MOST_TIMES_SLOWER);
    });

    /** @scenario "Long JSON text is redacted in time that grows with its length" */
    it.each([
      ["each number", /\b\d{6}\b/g],
      ["the end of each number", /(?<=\b\d{3})\d{3}\b/g],
      ["the start of each number", /\b\d{3}(?=\d{3}\b)/g],
    ])("finishes on a long row when a custom pattern matches %s", RUNAWAY, (_label, pattern) => {
      const textOf = (share: number) =>
        JSON.stringify({ content: `${"123456 ".repeat(11_500 * share)}\nend` });
      const redact = redactingWith(pattern);

      expect(redact(textOf(1)).text).not.toContain("123456");
      expect(timesSlower({ textOf, redact })).toBeLessThan(MOST_TIMES_SLOWER);
    });

    /** @scenario "Long JSON text is redacted in time that grows with its length" */
    it.each([
      ["a country code and a phone number", "+1\t415 555 1234\t12\n", /\bnone\b/g],
      ["numbers that a pattern matches", "123\t4567\t89012\n", /\b\d{3}\b/g],
      ["IBANs that a pattern cuts", "DE89\t3704\t0044\t0532\t0130\t00\n", /\b[A-Z]{2}\d{2}\b/g],
    ])("finishes on rows of %s", RUNAWAY, (_label, row, pattern) => {
      const written = JSON.stringify(row).length - 2;
      const textOf = (share: number) =>
        JSON.stringify({ content: row.repeat(Math.floor((245_000 * share) / written)) });

      expect(timesSlower({ textOf, redact: redactingWith(pattern) })).toBeLessThan(
        MOST_TIMES_SLOWER,
      );
    });

    /** @scenario "A field of many megabytes is scanned for credentials in line with its length" */
    it("finishes on a field of megabytes with a credential in every part", RUNAWAY, () => {
      const [, key] = CREDENTIALS[3]!;
      const line = String.raw`a line of text, \n`;
      const part = `${line.repeat(8_000)} ${key} `;
      const textOf = (share: number) => `{"c":"${part.repeat(40 * share)}"}`;

      expect(secrets(textOf(1))).not.toContain(key);
      expect(timesSlower({ textOf, redact: secrets })).toBeLessThan(MOST_TIMES_SLOWER);
    });

    /** @scenario "A field of many megabytes is scanned for credentials in line with its length" */
    it("cuts a text into its slices once for all rules that share them", () => {
      const scan = new TextScan("abcdefgh");
      const windowsOf = vi.fn(() => [
        { from: 0, to: 4 },
        { from: 4, to: 8 },
      ]);
      const mark = () => "[SECRET]";
      scan.replace([
        { regex: /cdef/g, replacementOf: mark, windowsOf },
        { regex: /defg/g, replacementOf: mark, windowsOf },
        { regex: /bcdefg/g, replacementOf: mark },
      ]);

      expect(windowsOf).toHaveBeenCalledTimes(1);
      expect(scan.redacted()).toBe("a[SECRET]h");
    });

    it("masks every card number in a long list", () => {
      const redacted = pii(`[${"4111111111111111,".repeat(1_000)}1]`);

      expect(JSON.parse(redacted)).toEqual([...Array(1_000).fill("[CREDIT_CARD]"), 1]);
    });

    /** @scenario "Deeply nested quotes do not slow redaction down" */
    it.each([0, 9])("finishes on hundreds of nested quotes and %i credentials", RUNAWAY, (keys) => {
      const found = CREDENTIALS.slice(3, 3 + keys).map(([, value]) => value);
      const textOf = (share: number) => `${nestedQuotes(500_000 * share)} ${found.join(" ")}`;
      const redacted = secrets(textOf(1));

      for (const value of found) expect(redacted).not.toContain(value);
      expect(timesSlower({ textOf, redact: secrets })).toBeLessThan(MOST_TIMES_SLOWER);
    });
  });
});
