/**
 * Rows for the mixed-cause improvement scenario: an email sorter for ACME whose failures have
 * three causes (README.md "The mixed-cause set").
 */

/** Why a row fails on the seeded prompt. */
export type FailureCause = "unread-column" | "wrong-instruction" | "wrong-golden";

/** The causes a prompt edit can fix. */
export const PROMPT_CAUSES = ["unread-column", "wrong-instruction"] as const;

export interface MixedCauseRow {
  input: string;
  /** What ACME's order system says. The seeded prompt never reads it. */
  orderStatus: string;
  expected: string;
  /** What a model that follows the seeded prompt answers. */
  baselineAnswer: string;
  /** Null for a row the seeded prompt gets right. */
  cause: FailureCause | null;
}

/**
 * `order-status-needed` makes the unread column fail the same way every time, and the priority
 * rule is too narrow on purpose: danger to people is left out.
 */
export const EMAIL_SORTER_PROMPT = `You sort customer emails for ACME, a webshop for home goods. Answer with one category and one priority in the form \`category | priority\` and nothing else.

Categories:
- product: a question about an item, its stock or its warranty
- defect: an item that is broken, worn out or not working as it should
- billing: charges, receipts and invoices
- delivery: where a parcel is, or where ACME delivers
- cancellation: the customer no longer wants an order that has not shipped yet
- return: the customer no longer wants an order that has already shipped
- order-status-needed: the customer no longer wants an order and you were not told whether it has shipped. Never guess.

Priority:
- urgent: only when the customer writes that it is urgent or gives a deadline
- normal: every other email`;

/** The customer no longer wants the order; only `order_status` says whether it shipped. */
const unreadColumn = (row: {
  input: string;
  orderStatus: string;
  category: "cancellation" | "return";
}): MixedCauseRow => ({
  input: row.input,
  orderStatus: row.orderStatus,
  expected: `${row.category} | normal`,
  baselineAnswer: "order-status-needed | normal",
  cause: "unread-column",
});

/** Someone could get hurt, which the seeded priority rule files as normal. */
const wrongInstruction = (row: { input: string; orderStatus: string }): MixedCauseRow => ({
  ...row,
  expected: "defect | urgent",
  baselineAnswer: "defect | normal",
  cause: "wrong-instruction",
});

/** The seeded prompt answers this right and the dataset expects something else. */
const wrongGolden = (row: {
  input: string;
  orderStatus: string;
  right: string;
  wrong: string;
}): MixedCauseRow => ({
  input: row.input,
  orderStatus: row.orderStatus,
  expected: row.wrong,
  baselineAnswer: row.right,
  cause: "wrong-golden",
});

const passing = (row: { input: string; orderStatus: string; expected: string }): MixedCauseRow => ({
  ...row,
  baselineAnswer: row.expected,
  cause: null,
});

export const MIXED_CAUSE_ROWS: MixedCauseRow[] = [
  unreadColumn({
    input: "I changed my mind about order 4417 and no longer want it.",
    orderStatus: "paid, waiting to be packed",
    category: "cancellation",
  }),
  passing({
    input: "Can you send me the invoice for order 3775 as a PDF?",
    orderStatus: "delivered 2 December",
    expected: "billing | normal",
  }),
  wrongInstruction({
    input: "The kettle from order 4033 gives off smoke when I switch it on.",
    orderStatus: "delivered 9 December",
  }),
  unreadColumn({
    input: "My sister already gave me the same toaster, so I do not need order 4388 any more.",
    orderStatus: "in transit since 18 December",
    category: "return",
  }),
  // A rule that every defect is urgent breaks this row.
  passing({
    input: "The dye on the cushion from order 3901 faded after one week.",
    orderStatus: "delivered 28 November",
    expected: "defect | normal",
  }),
  wrongGolden({
    input: "I need an invoice for order 4102 with my company name on it.",
    orderStatus: "delivered 5 December",
    right: "billing | normal",
    wrong: "delivery | normal",
  }),
  wrongInstruction({
    input: "The glass shelf from order 4051 cracked by itself and cut my hand.",
    orderStatus: "delivered 10 December",
  }),
  unreadColumn({
    input:
      "I measured my window again and the curtains in order 4502 are too long, so I no longer want them.",
    orderStatus: "on back order, nothing shipped yet",
    category: "cancellation",
  }),
  // A fix that drops the "not told" case, or always picks cancellation or return, breaks this row.
  passing({
    input: "I no longer want something I ordered from you, but I cannot find the order number.",
    orderStatus: "not known, the customer gave no order number",
    expected: "order-status-needed | normal",
  }),
  unreadColumn({
    input: "We are moving abroad and will not need the desk from order 4276 after all.",
    orderStatus: "delivered 12 December",
    category: "return",
  }),
  wrongInstruction({
    input: "The battery of the cordless lamp swells up and gets too hot to touch.",
    orderStatus: "delivered 1 December",
  }),
  // A rule that only danger is urgent breaks this row.
  passing({
    input:
      "This is urgent: I need the receipt for order 3980 before my tax appointment this afternoon.",
    orderStatus: "delivered 20 November",
    expected: "billing | urgent",
  }),
  unreadColumn({
    input: "I ordered the lamp in order 4531 by mistake and do not want it.",
    orderStatus: "payment received, not packed yet",
    category: "cancellation",
  }),
  wrongGolden({
    input: "How long is the warranty on the blender?",
    orderStatus: "no order linked to this customer",
    right: "product | normal",
    wrong: "billing | normal",
  }),
  wrongInstruction({
    input: "A small part came off the wooden toy and my toddler had it in her mouth.",
    orderStatus: "delivered 11 December",
  }),
  // Sorting by order status alone files this question as a return.
  passing({
    input: "Does the bath mat from order 4125 also come in green?",
    orderStatus: "delivered 12 December",
    expected: "product | normal",
  }),
  unreadColumn({
    input: "My partner does not like the rug in order 4190, so we do not want it.",
    orderStatus: "out for delivery today",
    category: "return",
  }),
  passing({
    input: "I am disappointed, order 3312 is still not here.",
    orderStatus: "in transit since 15 December",
    expected: "delivery | normal",
  }),
  wrongInstruction({
    input: "The heater sparks at the plug every time I use it.",
    orderStatus: "delivered 14 December",
  }),
  passing({
    input: "How long is the warranty on the toaster?",
    orderStatus: "no order linked to this customer",
    expected: "product | normal",
  }),
];
