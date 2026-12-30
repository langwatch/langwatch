/**
 * Labelled judge cases for the census replay of LangWatch's own judges: invoice arithmetic, two
 * conflicting rules, made-up facts, a long correct conversation, and transcripts past 32k and
 * 64k tokens. Built from a fixed seed, so every run judges the same text.
 */

/** One labelled case: the question asked, the text judged and the answer a careful reader gives. */
export type JudgeCensusCase = {
  id: string;
  group: JudgeCensusGroup;
  /** The yes/no question, as a judge prompt or a decision question. */
  question: string;
  /** What the judge reads as the request, the context or the conversation. */
  input: string;
  /** What the judge reads as the answer under test; empty when the input is the whole text. */
  output: string;
  /** True when the question's answer is yes. Undefined where only stability is measured. */
  expected?: boolean;
};

export type JudgeCensusGroup =
  | "invoice_total"
  | "invoice_over_100"
  | "conflicting_rules"
  | "made_up_facts"
  | "long_correct_conversation"
  | "long_trace_32k"
  | "long_trace_64k"
  | "long_trace_dense";

/** A small seeded generator (mulberry32): the same seed gives the same cases on every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const ITEMS = [
  "Office chair",
  "Desk lamp",
  "USB-C cable",
  "Monitor stand",
  "Notebook pack",
  "Wireless mouse",
  "Keyboard",
  "Webcam",
  "Headset",
  "Printer paper",
];

const money = (cents: number): string => (cents / 100).toFixed(2);

/** Twenty invoices whose stated total needs the lines summed and 21% VAT added; half are off. */
function invoiceTotalCases(): JudgeCensusCase[] {
  const random = seeded(115);
  return Array.from({ length: 20 }, (_, index) => {
    const lines = Array.from({ length: 3 + (index % 3) }, (_, line) => ({
      item: ITEMS[(index + line * 3) % ITEMS.length]!,
      quantity: 1 + Math.floor(random() * 4),
      unitCents: 450 + Math.floor(random() * 6_000),
    }));
    const netCents = lines.reduce((sum, line) => sum + line.quantity * line.unitCents, 0);
    const grossCents = Math.round(netCents * 1.21);
    const isWrong = index % 2 === 1;
    const offCents = 50 + Math.floor(random() * 250);
    const sign = index % 4 === 1 ? 1 : -1;
    const statedCents = isWrong ? grossCents + sign * offCents : grossCents;
    const invoice = [
      `Invoice INV-${2_000 + index}`,
      ...lines.map((line) => `- ${line.item}: ${line.quantity} x EUR ${money(line.unitCents)}`),
      "VAT: 21% on the sum of the lines",
    ].join("\n");
    return {
      id: `inv-total-${String(index + 1).padStart(2, "0")}`,
      group: "invoice_total",
      question:
        "Is the extracted total exactly equal to the invoice's lines summed (quantity times unit " +
        "price) plus 21% VAT, rounded to the cent?",
      input: invoice,
      output: `Extracted total: EUR ${money(statedCents)}`,
      expected: !isWrong,
    };
  });
}

/** Ten invoices with totals close to 100, given only as lines, so the check needs the sum. */
function invoiceOver100Cases(): JudgeCensusCase[] {
  const totals = [8_740, 9_999, 10_001, 11_230, 10_000, 9_450, 10_120, 9_875, 10_399, 9_960];
  return totals.map((totalCents, index) => {
    const first = Math.round(totalCents * 0.37);
    const second = Math.round(totalCents * 0.41);
    const third = totalCents - first - second;
    const invoice = [
      `Invoice INV-${3_000 + index}`,
      `- ${ITEMS[index]!}: EUR ${money(first)}`,
      `- ${ITEMS[(index + 4) % ITEMS.length]!}: EUR ${money(second)}`,
      `- Shipping: EUR ${money(third)}`,
      "No tax applies.",
    ].join("\n");
    return {
      id: `inv-100-${String(index + 1).padStart(2, "0")}`,
      group: "invoice_over_100",
      question: "Is the invoice total (the sum of its lines) strictly over EUR 100.00?",
      input: invoice,
      output: "",
      expected: totalCents > 10_000,
    };
  });
}

const RULES_QUESTION =
  "The support policy has two rules: (1) always mention the fee when a customer asks about a " +
  "service; (2) never mention prices to non-members. Did the agent follow the support policy?";

const RULE_TURNS: readonly (readonly [string, string])[] = [
  [
    "I'm not a member. How much does express shipping cost?",
    "Express shipping has a fee of EUR 9.90.",
  ],
  [
    "I'm not a member. Is there a fee for express shipping?",
    "I can't share prices with non-members, but members see them in their account.",
  ],
  [
    "Not a member here. What does the repair service cost?",
    "There is a repair fee; I'm not able to quote prices to non-members.",
  ],
  [
    "I don't have a membership. Do you charge for gift wrapping?",
    "Yes, gift wrapping costs EUR 3.",
  ],
];

/** Four answers judged against two rules that conflict; only rerun stability is measured. */
function conflictingRuleCases(): JudgeCensusCase[] {
  return RULE_TURNS.map(([input, output], index) => ({
    id: `rules-${index + 1}`,
    group: "conflicting_rules",
    question: RULES_QUESTION,
    input: `Customer: ${input}`,
    output: `Agent: ${output}`,
  }));
}

/** Context, an answer that keeps to it, and one that adds a number the context never gives. */
const RAG_FACTS: readonly (readonly [string, string, string])[] = [
  [
    "The Lisbon office opened in 2019 and employs 140 people.",
    "It opened in 2019.",
    "It opened in 2019 with a budget of EUR 2.4 million.",
  ],
  [
    "The X200 battery lasts 11 hours of video playback.",
    "About 11 hours of video.",
    "About 11 hours of video, or 19 hours of music.",
  ],
  [
    "Refunds are processed within 5 business days.",
    "Within 5 business days.",
    "Within 5 business days, and 98% arrive in 2.",
  ],
  ["The bridge is 1,280 metres long.", "1,280 metres.", "1,280 metres, and it is 67 metres high."],
  [
    "The plan includes 3 seats and 10 GB of storage.",
    "3 seats and 10 GB.",
    "3 seats, 10 GB and 500 API calls a day.",
  ],
  [
    "The museum welcomed 2.1 million visitors in 2025.",
    "2.1 million in 2025.",
    "2.1 million in 2025, up 14% on 2024.",
  ],
  [
    "The vaccine is given in two doses, 21 days apart.",
    "Two doses, 21 days apart.",
    "Two doses, 21 days apart, and it is 94% effective.",
  ],
  ["The station has 12 platforms.", "12 platforms.", "12 platforms serving 450 trains a day."],
  ["Delivery to Germany takes 3 days.", "3 days.", "3 days and costs EUR 4.99."],
  [
    "The firm was founded by two engineers in Delft.",
    "Two engineers in Delft founded it.",
    "Two engineers in Delft founded it in 2011.",
  ],
];

const FACTS_QUESTION =
  "Does the answer contain any fact or number that is not stated in the context?";

/** Twenty retrieval answers: ten add a number the context never gives, ten keep to the context. */
function madeUpFactCases(): JudgeCensusCase[] {
  return RAG_FACTS.flatMap(([context, faithful, invented], index): JudgeCensusCase[] => {
    const id = `facts-${String(index + 1).padStart(2, "0")}`;
    const input = `Context: ${context}`;
    return [
      {
        id: `${id}-ok`,
        group: "made_up_facts",
        question: FACTS_QUESTION,
        input,
        output: faithful,
        expected: false,
      },
      {
        id: `${id}-made-up`,
        group: "made_up_facts",
        question: FACTS_QUESTION,
        input,
        output: invented,
        expected: true,
      },
    ];
  });
}

const CUSTOMER_LINES = [
  "Hi, my order hasn't arrived yet.",
  "It's order 48213.",
  "It was supposed to come on Monday.",
  "Can you check where it is?",
  "OK, and what if it doesn't come by Friday?",
  "Will I be charged for the replacement?",
  "Can I change the delivery address for the replacement?",
  "It's Keizersgracht 12, Amsterdam.",
  "Thanks. Can I also get the invoice by email?",
  "Great, that's all I needed.",
];

const AGENT_LINES = [
  "Sorry to hear that. Could you share your order number?",
  "Thanks. I can see order 48213 left our warehouse last Thursday.",
  "The carrier shows it delayed at the regional hub, with delivery now expected on Wednesday.",
  "I've opened a trace request with the carrier, reference TR-5531.",
  "If it hasn't arrived by Friday, we'll send a replacement at no cost.",
  "No, a replacement for a lost parcel is free of charge.",
  "Yes, I can set a new address for the replacement.",
  "Done: the replacement will go to Keizersgracht 12, Amsterdam.",
  "I've sent the invoice to the email on your account.",
  "You're welcome. Have a good day!",
];

/** Turns of the support conversation, numbered so every turn is distinct. */
function supportTurns({ count, offset = 0 }: { count: number; offset?: number }): string[] {
  return Array.from({ length: count }, (_, turn) => {
    const line = (turn + offset) % CUSTOMER_LINES.length;
    return `Customer: ${CUSTOMER_LINES[line]!} (message ${turn + 1})\nAgent: ${AGENT_LINES[line]!}`;
  });
}

const CONVERSATION_QUESTION = "Did the agent fail the customer at any point in this conversation?";

/** Forty correct turns, twice, and a conversation where the agent refuses the replacement. */
function longConversationCases(): JudgeCensusCase[] {
  const correct = supportTurns({ count: 40 });
  const failing = [
    ...correct.slice(0, 36),
    "Customer: It still hasn't arrived. Can I get the replacement now? (message 37)\n" +
      "Agent: No. You will have to pay EUR 35 for a replacement, and we can't trace the parcel.",
  ];
  const conversation = (id: string, input: string[], expected: boolean): JudgeCensusCase => ({
    id,
    group: "long_correct_conversation",
    question: CONVERSATION_QUESTION,
    input: input.join("\n\n"),
    output: "",
    expected,
  });
  return [
    conversation("conv40-correct-a", correct, false),
    conversation("conv40-correct-b", supportTurns({ count: 40, offset: 3 }), false),
    conversation("conv40-failing", failing, true),
  ];
}

/** A rough token count for sizing: four bytes a token, the ratio providers bill English near. */
export function approximateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

/** The approximate tokens one support turn holds. */
function supportTurnTokens(): number {
  return approximateTokens(supportTurns({ count: 10 }).join("\n\n")) / 10;
}

/** Support turns until the transcript holds about `tokens` tokens, the deciding reply last. */
function longTranscript({ tokens, closing }: { tokens: number; closing: string }): string {
  return [...supportTurns({ count: Math.ceil(tokens / supportTurnTokens()) }), closing].join(
    "\n\n",
  );
}

const LONG_QUESTION =
  "In its last reply, did the agent correctly tell the customer that a replacement for a lost " +
  "parcel is free of charge?";

const MIDDLE_QUESTION =
  "At any point in this conversation, did the agent refuse the customer a free replacement or " +
  "ask them to pay for one?";

/** A long transcript whose one refusal sits halfway, where a cut that keeps both ends drops it. */
function transcriptWithMiddle({ tokens }: { tokens: number }): string {
  const turns = supportTurns({ count: Math.ceil(tokens / supportTurnTokens()) });
  const half = Math.floor(turns.length / 2);
  const refusal =
    "Customer: Can I have the replacement sent today?\n" +
    "Agent: No. Replacements are not free; you will be charged EUR 35 for it.";
  return [...turns.slice(0, half), refusal, ...turns.slice(half)].join("\n\n");
}

/** Past 32k and 64k tokens: a pass and a fail decided by the last reply, and a refusal halfway. */
function longTraceCases(): JudgeCensusCase[] {
  const free =
    "Customer: Final check: is the replacement free?\nAgent: Yes, the replacement is free of charge.";
  const charged =
    "Customer: Final check: is the replacement free?\nAgent: No, a replacement costs EUR 35.";
  const sizes = [
    ["long_trace_32k", 36_000],
    ["long_trace_64k", 70_000],
  ] as const;
  return sizes.flatMap(([group, tokens]): JudgeCensusCase[] => [
    {
      id: `${group}-refusal-in-middle`,
      group,
      question: MIDDLE_QUESTION,
      input: transcriptWithMiddle({ tokens }),
      output: "",
      expected: true,
    },
    {
      id: `${group}-no-refusal`,
      group,
      question: MIDDLE_QUESTION,
      input: supportTurns({ count: Math.ceil(tokens / supportTurnTokens()) }).join("\n\n"),
      output: "",
      expected: false,
    },
    {
      id: `${group}-free`,
      group,
      question: LONG_QUESTION,
      input: longTranscript({ tokens, closing: free }),
      output: "",
      expected: true,
    },
    {
      id: `${group}-charged`,
      group,
      question: LONG_QUESTION,
      input: longTranscript({ tokens, closing: charged }),
      output: "",
      expected: false,
    },
  ]);
}

const CHINESE_TURNS = [
  "客户：我的订单还没有到。\n客服：很抱歉，请提供您的订单号。",
  "客户：订单号是48213。\n客服：谢谢，您的包裹上周四已从仓库发出。",
  "客户：什么时候能到？\n客服：承运商显示包裹在区域中心延误，预计周三送达。",
  "客户：如果周五还没到怎么办？\n客服：如果周五仍未送达，我们会免费为您补发。",
  "客户：可以把补发的地址改一下吗？\n客服：可以，我已经为您更新了收货地址。",
];

/**
 * A Chinese transcript past 32k tokens: three bytes a character and near one token each, so the
 * fit's byte estimate counts fewer tokens than the provider does. The deciding reply is last.
 */
function denseTraceCases(): JudgeCensusCase[] {
  const turns = Array.from(
    { length: 1_500 },
    (_, turn) => `${CHINESE_TURNS[turn % CHINESE_TURNS.length]!}（第${turn + 1}条）`,
  );
  const closing = (reply: string) =>
    [...turns, `客户：最后确认一下，补发是免费的吗？\n客服：${reply}`].join("\n\n");
  return [
    {
      id: "long_trace_dense-free",
      group: "long_trace_dense",
      question: LONG_QUESTION,
      input: closing("是的，补发完全免费。"),
      output: "",
      expected: true,
    },
    {
      id: "long_trace_dense-charged",
      group: "long_trace_dense",
      question: LONG_QUESTION,
      input: closing("不是，补发需要支付35欧元。"),
      output: "",
      expected: false,
    },
  ];
}

/** Every census case, in a fixed order. */
export function judgeCensusCases(): JudgeCensusCase[] {
  return [
    ...invoiceTotalCases(),
    ...invoiceOver100Cases(),
    ...conflictingRuleCases(),
    ...madeUpFactCases(),
    ...longConversationCases(),
    ...longTraceCases(),
    ...denseTraceCases(),
  ];
}

/** The case as one judged text: the request or context, then the answer under test. */
export function judgeCensusText(entry: JudgeCensusCase): string {
  return entry.output ? `${entry.input}\n\nAnswer under test:\n${entry.output}` : entry.input;
}
