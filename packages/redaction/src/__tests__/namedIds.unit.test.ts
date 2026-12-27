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
    "polisnummer",
    "POLISNUMMER",
    "polis_nr",
    "policyNumber",
    "PolicyNumber",
    "policy-number",
    "policy_id",
    "policyId",
    "schadenummer",
    "claimNumber",
    "claim_id",
    "burgerservicenummer",
    "bsn",
    "klantnummer",
    "klant_id",
    "customerId",
    "CUSTOMER_ID",
    "relatienummer",
    "dossiernummer",
    "patientId",
    "patient-id",
    "passport_number",
    "medicalRecordNumber",
  ])("finds the number under %s", (name) => {
    for (const text of [
      `{"${name}":"204417734"}`,
      `{"${name}": 204417734}`,
      `{\\"${name}\\":\\"204417734\\"}`,
      `${name}=204417734`,
      `${name}: 204417734`,
      `<${name}>204417734</${name}>`,
    ]) {
      expect(found(text)).toEqual(["204417734"]);
    }
  });

  /** @scenario "A number is hidden by the field name that stands before it" */
  it.each(["customer.policy_number", "polisnummer", "app.patientId"])(
    "finds the whole value of the attribute %s",
    (attributeName) => {
      expect(findNamedIds({ text: "204417734", attributeName })).toEqual([
        { entity: NAMED_ID_MARKER_ENTITY, start: 0, end: 9 },
      ]);
    },
  );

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
    "metadata.customer_id",
  ])("leaves the value of the attribute %s", (attributeName) => {
    expect(findNamedIds({ text: "204417734", attributeName })).toEqual([]);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it("leaves the customer id in metadata, which traces are grouped by", () => {
    const text = '{"customer_id":"CUS137284","policy_number":"88120045"}';
    const inMetadata = findNamedIds({ text, attributeName: "langwatch.metadata" });

    expect(inMetadata.map(({ start, end }) => text.slice(start, end))).toEqual(["88120045"]);
    expect(found(text)).toEqual(["CUS137284", "88120045"]);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it.each([
    '{"order_count":204417,"amount":1250000,"trace_id":"204417734","span_id":"20441773"}',
    '{"request_id":"req_20441773","timestamp":1766862000000,"created":"2026-12-27T19:00:00Z"}',
    '{"model":"claude-opus-4-20250514","prompt_tokens":20441,"policy":"strict"}',
    '{"id":"7f8c1d52-3b0a-4a57-9d55-0c2b7b5e6f10","tool_call_id":"call_20441773"}',
  ])("finds nothing in %s", (text) => {
    expect(found(text)).toEqual([]);
  });

  /** @scenario "A number straight after the words that name it is hidden" */
  it.each([
    ["Her passport number is X4471902.", "X4471902"],
    ["Driver's license: D123-4567-8901", "D123-4567-8901"],
    ["identity card no. 591 204 773", "591 204 773"],
    ["| Medical Record Number | MRN-1234567 |", "MRN-1234567"],
    ["<MedicalRecordNumber>LAC-0018295</MedicalRecordNumber>", "LAC-0018295"],
    ["**Customer ID:** CUS137284", "CUS137284"],
    ['{"customer_id":"cus137284"}', "cus137284"],
    [String.raw`{\"employeeId\": \"23-MKT-492\"}`, "23-MKT-492"],
    ["license plate FJQ 921", "FJQ 921"],
    ["SWIFT/BIC: INGBNL2A", "INGBNL2A"],
    ["BIC code DEUTDEFF500", "DEUTDEFF500"],
    ["Meine Reisepassnummer ist C01X00T47", "C01X00T47"],
    ["Kundennummer: 88210045", "88210045"],
    ["mijn rijbewijs nummer 5320198877", "5320198877"],
    ["Polisnummer: 2024-551203", "2024-551203"],
    ["schadenummer SCH-771204", "SCH-771204"],
    ["Policy Number: 88120045", "88120045"],
    ["numéro de client : FR-229104", "FR-229104"],
    ["mi pasaporte es AAB123456", "AAB123456"],
    ["carta d'identità n° CA00000AA", "CA00000AA"],
    ["मेरा पासपोर्ट नंबर K7712045 है", "K7712045"],
    ["పాస్‌పోర్ట్ నంబర్ K7712045", "K7712045"],
  ])("finds the number in %j", (text, id) => {
    expect(found(text)).toEqual([id]);
    expect(findNamedIds({ text })[0]?.entity).toBe(NAMED_ID_MARKER_ENTITY);
  });

  /** @scenario "An IBAN in groups and a labelled citizen service number are hidden" */
  it.each([
    ["Stort op NL91 ABNA 0417 1643 00 graag", "IBAN_CODE", "NL91 ABNA 0417 1643 00"],
    ["NL91 ABNA 0417 1643 00 OP NAAM VAN", "IBAN_CODE", "NL91 ABNA 0417 1643 00"],
    ["DE89-3704-0044-0532-0130-00", "IBAN_CODE", "DE89-3704-0044-0532-0130-00"],
    ["BSN 111222333", "NL_BSN", "111222333"],
    ["het burgerservicenummer van mijn dochter is 111 222 333", "NL_BSN", "111 222 333"],
    ['{"bsn":"111222333"}', "NL_BSN", "111222333"],
  ])("finds the number in %j", (text, entity, id) => {
    const [first] = findNamedIds({ text });

    expect([first?.entity, text.slice(first?.start, first?.end)]).toEqual([entity, id]);
  });

  /** @scenario "An IBAN in groups and a labelled citizen service number are hidden" */
  it.each(["NL92 ABNA 0417 1643 00", "Bestelling 111222333", "BSN € 111222333,50"])(
    "finds no valid number in %j",
    (text) => {
      expect(found(text)).toEqual([]);
    },
  );

  /** @scenario "A number straight after the words that name it is hidden" */
  it("finds a SWIFT code before another number", () => {
    expect(found("SWIFT code: INGBNL2A, customer number 88210045")).toEqual([
      "88210045",
      "INGBNL2A",
    ]);
  });

  /** @scenario "A number straight after the words that name it is hidden" */
  it.each([
    "Order X4471902 has shipped",
    "Bring your passport on 2026-12-27",
    "passport: 2026-12-27",
    "a passport in 2027",
    "The passport is valid until 12345678",
    "customer id: unknown",
    "customers 1234567 and counting",
    "the passports 12345678",
    "Compass number 12345678",
    "client_id: 1234567890",
    "customer_id: 7f8c1d52-3b0a-4a57-9d55-0c2b7b5e6f10",
    "taxonomy number 1234567",
    "a swift RESPONSE is welcome",
    "passport number: [PHONE_NUMBER]",
  ])("finds nothing in %j", (text) => {
    expect(found(text)).toEqual([]);
  });

  /** @scenario "One mark or word repeated for a whole text is read as fast as any text" */
  it.each([
    "passport ",
    "passport number is ",
    "customer id: ",
    "NL91 ABNA ",
    "111222333 ",
    "bsn 111 222 333 ",
    " ",
    "A1-",
    "swift bic ",
  ])("reads a long text of only %j without delay", (unit) => {
    const text = unit.repeat(200_000 / unit.length);
    const startedAt = performance.now();
    findNamedIds({ text });

    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });
});
