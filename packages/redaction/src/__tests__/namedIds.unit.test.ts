/**
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { describe, expect, it } from "vitest";

import { NAMED_ID_MARKER_ENTITY } from "../markers.ts";
import { findNamedIds } from "../namedIds.ts";

const found = (text: string): string[] =>
  findNamedIds({ text }).map(({ start, end }) => text.slice(start, end));

describe("findNamedIds", () => {
  /** @scenario "A number is hidden by the field name that stands before it" */
  it.each([
    "dossiernummer",
    "DOSSIERNUMMER",
    "dossier_nummer",
    "schadeNummer",
    "polisNummer",
    "klant-nummer",
    "burgerservicenummer",
    "PassportNumber",
    "passport_number",
    "claimNumber",
    "claim-number",
    "policy_number",
    "customerId",
    "CUSTOMER_ID",
    "patientNumber",
  ])("finds the number under %s", (name) => {
    for (const text of [
      `{"${name}":"730915528"}`,
      `{"${name}": 730915528}`,
      `{\\"${name}\\":\\"730915528\\"}`,
      `${name}=730915528`,
      `${name}: 730915528`,
      `<${name}>730915528</${name}>`,
    ]) {
      expect(found(text)).toEqual(["730915528"]);
    }
  });

  /** @scenario "A number is hidden by the field name that stands before it" */
  it.each(["crm.passport_number", "dossiernummer", "intake.claimNumber", "crm.customerId"])(
    "finds the whole value of the attribute %s",
    (attributeName) => {
      expect(findNamedIds({ text: "730915528", attributeName })).toEqual([
        { entity: NAMED_ID_MARKER_ENTITY, start: 0, end: 9 },
      ]);
    },
  );

  /** @scenario "Fields that are no personal number stay readable" */
  it.each([
    '{"case_number":"","id":"00f067aa0ba902b7"}',
    String.raw`{\"case_number\":\"\",\"id\":\"00f067aa0ba902b7\"}`,
    '{"passport_number": "", "order": 4471902}',
    '{"claim_number":"2024-01-15T10:30:00Z"}',
    "Medicare: 145.25",
    "health insurance: 1,245.50",
  ])("leaves %s", (text) => {
    expect(found(text)).toEqual([]);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it.each([
    "trace_id",
    "span_id",
    "request_id",
    "thread_id",
    "user_id",
    "order_count",
    "amount",
    "timestamp",
    "total_tokens",
    "created_at",
    "session.id",
    "langwatch.customer.id",
    "langwatch.customer_id",
    "customer_id",
    "metadata.customer_id",
    "langwatch.trace.customer_id",
    "ai.telemetry.metadata.customer_id",
    "ai.telemetry.metadata.customerId",
    "ai.settings.context.customer_id",
    "ai.settings.context.customerId",
  ])("leaves the value of the attribute %s", (attributeName) => {
    expect(findNamedIds({ text: "730915528", attributeName })).toEqual([]);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it.each([
    "ai.telemetry.metadata.customer_id",
    "ai.telemetry.metadata.customerId",
    "ai.settings.context.customer_id",
    "ai.settings.context.customerId",
  ])("leaves a customer id with letters under %s", (attributeName) => {
    expect(findNamedIds({ text: "CUST-1042", attributeName })).toEqual([]);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it.each([
    '{"title":"Order [draft","customer_id":"CUST-1042"}',
    '{"note":"{","customer_id":"GROUP550218"}',
    '{"note":"a \\"}\\" b","customerId":"CUST-1042"}',
  ])("leaves the customer id of the metadata %s", (text) => {
    expect(findNamedIds({ text, attributeName: "langwatch.metadata" })).toEqual([]);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it("leaves only the customer id under langwatch.trace, another name of the metadata", () => {
    const text = '{"customer_id":"CUST-1042","passport_number":"X4417082"}';
    const inTrace = findNamedIds({ text, attributeName: "langwatch.trace" });

    expect(inTrace.map(({ start, end }) => text.slice(start, end))).toEqual(["X4417082"]);
    expect(findNamedIds({ text: "CUST-1042", attributeName: "crm.customer_id" })).toHaveLength(1);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it("leaves the customer id in metadata, which traces are grouped by", () => {
    const text = '{"customer_id":"TNT550218","passport_number":"X4417082"}';
    const inMetadata = findNamedIds({ text, attributeName: "langwatch.metadata" });

    expect(inMetadata.map(({ start, end }) => text.slice(start, end))).toEqual(["X4417082"]);
    expect(found(text)).toEqual(["TNT550218", "X4417082"]);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it.each([
    '{"order_count":730915,"amount":2400000,"trace_id":"730915528","span_id":"73091552"}',
    '{"request_id":"req_73091552","timestamp":1766862000000,"created":"2026-12-27T19:00:00Z"}',
    '{"model":"claude-opus-4-20250514","prompt_tokens":73091,"policy":"strict"}',
    '{"id":"0d3c8a51-6b7e-4f20-9a14-5e8f1b2c7d60","tool_call_id":"call_73091552"}',
    "passport number: 0d3c8a51-6b7e-4f20-9a14-5e8f1b2c7d60",
    "passport number: 2025-03-14",
    "passport number: 14-Mar-2025",
    "passport number: onlyLetters_here",
    "passport number: [PHONE_NUMBER]",
    "passport number: unknown",
  ])("finds nothing in %s", (text) => {
    expect(found(text)).toEqual([]);
  });

  /** @scenario "An IBAN in groups and a labelled citizen service number are hidden" */
  it.each([
    ["Pay to NL91 ABNA 0417 1643 00 please", "IBAN_CODE", "NL91 ABNA 0417 1643 00"],
    ["NL91 ABNA 0417 1643 00 IN THE NAME OF", "IBAN_CODE", "NL91 ABNA 0417 1643 00"],
    ["DE89-3704-0044-0532-0130-00", "IBAN_CODE", "DE89-3704-0044-0532-0130-00"],
    ["BSN 111222333", "NL_BSN", "111222333"],
    ["Het BSN van Joost is 111 222 333", "NL_BSN", "111 222 333"],
    ['{"bsn":"111222333"}', "NL_BSN", "111222333"],
  ])("finds the number in %j", (text, entity, id) => {
    const [first] = findNamedIds({ text });

    expect([first?.entity, text.slice(first?.start, first?.end)]).toEqual([entity, id]);
  });

  /** @scenario "An IBAN in groups and a labelled citizen service number are hidden" */
  it("finds two numbers in groups right after each other", () => {
    expect(found("AT61 1904 3002 3457 3201 DE89 3704 0044 0532 0130 00")).toEqual([
      "AT61 1904 3002 3457 3201",
      "DE89 3704 0044 0532 0130 00",
    ]);
  });

  /** @scenario "An IBAN in groups and a labelled citizen service number are hidden" */
  it.each([
    ["NL92 ABNA 0417 1643 00 NL91 ABNA 0417 1643 00", "NL91 ABNA 0417 1643 00"],
    ["DE88 3704 0044 0532 0130 00 AT61 1904 3002 3457 3201", "AT61 1904 3002 3457 3201"],
    ["Het BSN van Joost is 100 111 222 333", "111 222 333"],
  ])("finds the number after one with wrong check digits in %s", (text, id) => {
    expect(found(text)).toEqual([id]);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it("finds no bank code in the field after an empty one", () => {
    expect(found('{"swift_code":"","id":"DEUTDEFF"}')).toEqual([]);
    expect(found('{"swift_code":"DEUTDEFF","id":""}')).toEqual(["DEUTDEFF"]);
  });

  /** @scenario "A number straight after the words that name it is hidden" */
  it.each(["Ab1234567", "EMP_123456", "Emp-00412x"])("finds %s, which mixes its letters", (id) => {
    expect(found(`passport number: ${id}, employee id: ${id}`)).toEqual([id, id]);
  });

  /** @scenario "A number straight after the words that name it is hidden" */
  it("finds a licence plate with two digits, and no other number that short", () => {
    expect(found("license plate: AB-12-CD, kenteken: 12-XYZ-K")).toEqual(["AB-12-CD", "12-XYZ-K"]);
    expect(found("passport number: AB-12-CD")).toEqual([]);
  });

  /** @scenario "An IBAN in groups and a labelled citizen service number are hidden" */
  it.each(["NL92 ABNA 0417 1643 00", "Pakket 111222333", "BSN € 111222333,50"])(
    "finds no valid number in %j",
    (text) => {
      expect(found(text)).toEqual([]);
    },
  );

  /** @scenario "A number straight after the words that name it is hidden" */
  it("finds a bank code and the number after it", () => {
    const text = "BIC: DEUTDEFF500, passport number X4417082";
    expect(found(text).toSorted()).toEqual(["DEUTDEFF500", "X4417082"]);
  });

  /** @scenario "One mark or word repeated for a whole text is read as fast as any text" */
  it.each([
    "passport ",
    "passport number is ",
    "dossiernummer: ",
    "NL91 ABNA ",
    "111222333 ",
    "bsn 111 222 333 ",
    " ",
    "A1-",
    "BIC code ",
  ])("reads a long text of only %j without delay", (unit) => {
    const text = unit.repeat(200_000 / unit.length);
    const startedAt = performance.now();
    findNamedIds({ text });

    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });
});
