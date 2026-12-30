/** Spec: modules/data-privacy/specs/pii-local-names.feature */
import { describe, expect, it } from "vitest";

import { localNamesIn } from "../pii-local-names.rules.ts";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

/** The text with each finding replaced by its marker. */
function hidden(text: string): string {
  let out = "";
  let at = 0;
  for (const { entity, start, end } of localNamesIn({ text, segmenter })) {
    out += `${text.slice(at, start)}[${entity}]`;
    at = end;
  }
  return out + text.slice(at);
}

/** Milliseconds to read 50,000 characters of one piece repeated, the best of three. */
function quickestReadOf(piece: string): number {
  const text = piece.repeat(Math.ceil(50_000 / piece.length)).slice(0, 50_000);
  const times = [1, 2, 3].map(() => {
    const start = performance.now();
    localNamesIn({ text, segmenter });
    return performance.now() - start;
  });
  return Math.min(...times);
}

describe("given a text checked for names and places in this process", () => {
  /** @scenario "Names and places in a sentence are hidden" */
  it.each([
    [
      "Hi, my name is Julia Brandt and I live in Rotterdam.",
      "Hi, my name is [PERSON] and I live in [LOCATION].",
    ],
    ["I am Pedro Garcia", "I am [PERSON]"],
    ["Ich heiße Jonas Weber und wohne in Hamburg.", "Ich heiße [PERSON] und wohne in [LOCATION]."],
    [
      "Bonjour, je m'appelle Camille Laurent, j'habite à Lyon.",
      "Bonjour, je m'appelle [PERSON], j'habite à [LOCATION].",
    ],
    ["Меня зовут Ирина Соколова, я живу в Казани.", "Меня зовут [PERSON], я живу в [LOCATION]."],
    ["मेरा नाम अमित शर्मा है और मैं दिल्ली में रहता हूँ।", "मेरा नाम [PERSON] है और मैं [LOCATION] में रहता हूँ।"],
  ])("hides the name and the place in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "A name in small letters is found after words that announce it" */
  it("finds a name in small letters whose words are rarely anything else", () => {
    expect(hidden("my name is priya nair, can you change my delivery address?")).toBe(
      "my name is [PERSON], can you change my delivery address?",
    );
    expect(hidden("my name is john smith")).toBe("my name is [PERSON]");
  });

  /** @scenario "A name ends where its sentence ends" */
  it.each([
    ["My name is Julia Brandt. The order was late", "My name is [PERSON]. The order was late"],
    ["My name is Julia Brandt! The order was late", "My name is [PERSON]! The order was late"],
    ["Did you ask Julia Brandt? The order was late", "Did you ask [PERSON]? The order was late"],
    ["My name is Julia Brandt.\nThe order was late", "My name is [PERSON].\nThe order was late"],
    ["My name is Julia Brandt!\nThe order was late", "My name is [PERSON]!\nThe order was late"],
    ["Did you ask Julia Brandt?\nThe order was late", "Did you ask [PERSON]?\nThe order was late"],
    ["My name is Julia Brandt.The order was late", "My name is [PERSON].The order was late"],
    ["My name is Julia Brandt!The order was late", "My name is [PERSON]!The order was late"],
    ["Did you ask Julia Brandt?The order was late", "Did you ask [PERSON]?The order was late"],
    ["Ich heiße Julia Brandt.Die Bestellung fehlt", "Ich heiße [PERSON].Die Bestellung fehlt"],
    ["Me llamo Ana Ruiz.El pedido llegó tarde", "Me llamo [PERSON].El pedido llegó tarde"],
    ["Ich heiße Julia Brandt. Die Bestellung fehlt", "Ich heiße [PERSON]. Die Bestellung fehlt"],
    ["Me llamo Ana Ruiz. El pedido llegó tarde", "Me llamo [PERSON]. El pedido llegó tarde"],
    ["Je m'appelle Marie Dupont. La commande manque", "Je m'appelle [PERSON]. La commande manque"],
    ["Il mio nome è Marco Rossi. Il pacco manca", "Il mio nome è [PERSON]. Il pacco manca"],
    ["He lives in Rotterdam. The order was late", "He lives in [LOCATION]. The order was late"],
  ])("ends the name with its sentence in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "A name ends where its sentence ends" */
  it.each([
    ["I am Julia Brandt. Peter called", "I am [PERSON]. [PERSON] called"],
    ["I am Julia Brandt.Peter called", "I am [PERSON].[PERSON] called"],
    ["I am Julia Brandt. Peter Smith called", "I am [PERSON]. [PERSON] called"],
    ["John Doe.Julia came home", "[PERSON].[PERSON] came home"],
    ["John Doe. Julia came home", "[PERSON]. [PERSON] came home"],
    ["She moved to New York. Julia stayed", "She moved to [LOCATION]. [PERSON] stayed"],
  ])("finds two names in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "A name ends where its sentence ends" */
  it.each([
    ["My name is J. Brandt", "My name is [PERSON]"],
    ["My name is J.Brandt", "My name is [PERSON]"],
    ["My name is J.M. Brandt", "My name is [PERSON]"],
    ["My name is J. M. Brandt", "My name is [PERSON]"],
    ["My name is Julia M. Brandt", "My name is [PERSON]"],
    ["My name is Julia M. Brandt. The order was late", "My name is [PERSON]. The order was late"],
    ["I spoke to Dr. Brandt", "I spoke to [PERSON]"],
    ["My name is Maria J. Silva", "My name is [PERSON]"],
    ["My name is Wm. Smith", "My name is [PERSON]"],
    ["He is from St. Louis", "He is from [LOCATION]"],
  ])("keeps the name whole in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "A name ends where its sentence ends" */
  it.each([
    "Write to julia.brandt@example.com today",
    "Visit acme.com today",
    "Visit Acme.com today",
  ])("takes no name or place from the dots of %s", (text) => {
    expect(hidden(text)).toBe(text);
  });

  /** @scenario "Ordinary words with a capital stay readable" */
  it.each([
    "What is the refund policy for orders placed on Monday?",
    "You are a helpful assistant. Answer in English. Use Python and React when needed.",
    "Summarise the API response and return JSON with the fields UserName and OrderId.",
    "Error: TypeError at UserService.getName (src/services/User.ts:42) Cannot read properties",
    "# System Prompt\n## Tone and Style\nBe concise. Never Reveal Internal Notes.",
  ])("finds nothing in %s", (text) => {
    expect(hidden(text)).toBe(text);
  });

  /** @scenario "A product with the name of a person stays readable" */
  it.each([
    "Ask Claude to review it.",
    "You are Claude, a helpful assistant.",
    "Written in Ruby.",
    "Is it on Siri, Alexa or both?",
    "It speaks French, German and Dutch.",
    "The next release is on Jan 5.",
  ])("finds nothing in %s", (text) => {
    expect(hidden(text)).toBe(text);
  });

  /** @scenario "A product with the name of a person stays readable" */
  it.each([
    ["Did you ask Claude Brandt?", "Did you ask [PERSON]?"],
    ["My name is Claude.", "My name is [PERSON]."],
    ['{"content":"I am Julia Brandt"}', '{"content":"I am [PERSON]"}'],
  ])("hides the person in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "The values of a JSON object are checked and its keys are kept" */
  it("finds the name and the city of a JSON object and no key", () => {
    const text = '{"UserName": "Julia Brandt", "City": "Rotterdam", "Status": "Active"}';

    expect(hidden(text)).toBe('{"UserName": "[PERSON]", "City": "[LOCATION]", "Status": "Active"}');
  });

  /** @scenario "The values of a JSON object are checked and its keys are kept" */
  it.each([
    '{"Prénom Julia": 1, "Julia Brandt": 2}',
    '{"The full name of the person who placed the order Julia Brandt": 1}',
    '{"Julia Brandt"          : 2}',
    `{${" ".repeat(300)}"Julia Brandt": 2}`,
    '{\n    "Julia O\'Brien": 2,\n    "Julia Brandt/Berlin": 3}',
    String.raw`{"answer": "{\"Julia Brandt\": 2}"}`,
    '{"दिल्ली": 1}',
    '{"我叫王小明": 1}',
  ])("keeps the keys of %s", (text) => {
    expect(hidden(text)).toBe(text);
  });

  /** @scenario "The values of a JSON object are checked and its keys are kept" */
  it("finds a quoted name inside a value, though a colon follows it", () => {
    const text = String.raw`{"content":"Contact \"Julia Brandt\"    : urgent"}`;

    expect(hidden(text)).toBe(String.raw`{"content":"Contact \"[PERSON]\"    : urgent"}`);
  });

  /** @scenario "The values of a JSON object are checked and its keys are kept" */
  it("finds names without capitals in the values of a JSON object", () => {
    expect(hidden('{"दिल्ली": "दिल्ली"}')).toBe('{"दिल्ली": "[LOCATION]"}');
    expect(hidden('{"我叫王小明": "我叫王小明"}')).toBe('{"我叫王小明": "我叫[PERSON]"}');
  });

  /** @scenario "A Chinese name is found after words that announce it or before a title" */
  it("finds a Chinese name by the words around it", () => {
    expect(hidden("我叫王小明，我想退货。")).toBe("我叫[PERSON]，我想退货。");
    expect(hidden("李伟先生明天来。")).toBe("[PERSON]先生明天来。");
    expect(hidden("王小明先生明天来。")).toBe("[PERSON]先生明天来。");
    expect(hidden("刘德华先生明天来。")).toBe("[PERSON]先生明天来。");
    expect(hidden("高级经理明天来。")).toBe("高级经理明天来。");
    expect(hidden("王明天来。")).toBe("王明天来。");
    expect(hidden("我昨天见到了王小明。")).toBe("我昨天见到了王小明。");
  });

  /** @scenario "A Chinese name is found after words that announce it or before a title" */
  it("finds the name before a title where the word before it is a surname too", () => {
    expect(hidden("向王小明先生问好")).toBe("向[PERSON]先生问好");
    expect(hidden("高级经理")).toBe("高级经理");
  });

  /** @scenario "A Chinese name is found after words that announce it or before a title" */
  it.each(["Patient: 高血压", "Patient: 高血糖", "name: 白色", '{"name":"黄金"}', "Name: 金项链"])(
    "leaves the ordinary word after the label in %s",
    (text) => {
      expect(hidden(text)).toBe(text);
    },
  );

  /** @scenario "A Chinese name is found after words that announce it or before a title" */
  it.each(["Full name: 刘德华", "Patient name: 刘德华", "customer_name: 刘德华", "姓名：刘德华"])(
    "finds a name that is also a word of the splitter after the label in %s",
    (text) => {
      expect(hidden(text)).toMatch(/[:：]\s?\[PERSON\]$/);
    },
  );

  /** @scenario "A person and a place beside each other are two findings" */
  it.each([
    ["Jan van der Berg in Rotterdam", "[PERSON] in [LOCATION]"],
    ["I met Jan van der Berg in Rotterdam.", "I met [PERSON] in [LOCATION]."],
    ["Ze belt uit Rotterdam en Julia Brandt komt", "Ze belt uit [LOCATION] en [PERSON] komt"],
  ])("keeps the place apart from a surname that is a place too in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "Names and places in a sentence are hidden" */
  it.each(["Name: राहुल शर्मा", "NAME: రాహుల్ శర్మ", "Customer: 王小明"])(
    "finds the name after a label with a capital in %s",
    (text) => {
      expect(hidden(text)).toMatch(/^\w+: \[PERSON\]$/);
    },
  );

  /** @scenario "Names in Japanese, Korean and Thai are not looked for" */
  it.each(["私の名前は田中太郎です。", "제 이름은 김민수입니다.", "ผมชื่อสมชาย ใจดี"])(
    "finds nothing in %s",
    (text) => {
      expect(localNamesIn({ text, segmenter })).toEqual([]);
    },
  );

  /** @scenario "One mark or word repeated for a whole text is read as fast as any text" */
  it.each([
    ["backslashes", "\\"],
    ["quotes", '"'],
    ["escaped quotes", '\\"'],
    ["spaces", " "],
    ["digits", "7"],
    ["one capital letter", "A"],
    ["commas", ","],
    ["a month", "May "],
    ["a place of several words", "New York "],
    ["words that join names", "Maria de la "],
    ["house numbers", "12 1st "],
    ["Chinese characters", "李"],
    ["names joined by hyphens", "Julia-"],
    ["small words joined by dots", "julia."],
    ["JSON keys", '{"name":'],
  ])("reads a text of nothing but %s without starting over", (_, piece) => {
    const plain = quickestReadOf("Julia Brandt from Rotterdam called about her order. ");

    expect(quickestReadOf(piece)).toBeLessThan(12 * plain);
  });

  /** @scenario "Every finding covers the text it was read from" */
  it("finds the same name at each of its places in a long text", () => {
    const text = "Julia Brandt from Rotterdam called about her order.\n".repeat(500);

    const found = localNamesIn({ text, segmenter });

    expect(found).toHaveLength(1_000);
    expect(found.every(({ start }, i) => start >= (found[i - 1]?.end ?? 0))).toBe(true);
    expect(new Set(found.map(({ start, end }) => text.slice(start, end)))).toEqual(
      new Set(["Julia Brandt", "Rotterdam"]),
    );
  });

  /** @scenario "Every finding covers the text it was read from" */
  it("finds two streets with one house number between them once", () => {
    expect(hidden('{"city":"Kerkstraat 12 Hoofdstraat"}')).toBe('{"city":"[LOCATION]"}');
  });
});

describe("given text in capitals, initials and the best known places", () => {
  /** @scenario "Ordinary words in capitals stay readable" */
  it.each([
    "IMPORTANT: YOU MUST ANSWER IN JSON",
    "DO NOT REPLY TO THIS EMAIL",
    "ERROR FAILED TO CONNECT TO DATABASE SERVER",
    "INSERT INTO Invoices (Id, Total) VALUES (1, 20)",
    "DELETE FROM sessions WHERE expired = true",
    "WHERE IS MY ORDER? I WANT TO SPEAK TO A HUMAN",
    "You are a helpful assistant.\nALWAYS REPLY IN ENGLISH AND NEVER SWITCH TO ANOTHER LANGUAGE.\nBe brief.",
    "Run SELECT id FROM orders WHERE total > 10 and tell me the count.",
    "FATAL: COULD NOT WRITE TO FILE, MOVING ON TO THE NEXT STEP",
    "I WANT TO SPEAK TO YOU",
    "CONVERT TO UPPER CASE",
    "MOVE TO ROOM 4",
    "PLEASE ANSWER, IN ENGLISH, WITH JSON",
    "THE JOB FAILED, IN STEP 3",
    "ANSWER YES, OR SAY NO",
    "CRITICAL: CONNECTION TO QUEUE LOST, RECONNECTING IN 10 SECONDS",
    "THE PRICE IS TOO HIGH",
    "WAIT FOR THE GREEN LIGHT",
  ])("keeps %s as sent", (text) => {
    expect(hidden(text)).toBe(text);
  });

  /** @scenario "Ordinary words in capitals stay readable" */
  it.each([
    ["INVOICE FOR JAMES WHITAKER", "INVOICE FOR [PERSON]"],
    ["SHIPPED FROM ROTTERDAM TO HAMBURG", "SHIPPED FROM [LOCATION] TO [LOCATION]"],
    ["FLIGHT FROM BOSTON TO DENVER", "FLIGHT FROM [LOCATION] TO [LOCATION]"],
    ["JOHN BAKER IN DALLAS", "[PERSON] IN [LOCATION]"],
    ["CALL GRACE TO CONFIRM", "CALL [LOCATION] TO CONFIRM"],
    ["WE MOVED TO LAS VEGAS", "WE MOVED TO [LOCATION]"],
    ["SENT TO NEW JERSEY", "SENT TO [LOCATION]"],
    ["Carmel, IN 46032", "[LOCATION], [LOCATION] 46032"],
    ["DELIVER TO 12 HIGH STREET, BATH", "DELIVER TO [LOCATION], [LOCATION]"],
    ["BORN IN US", "BORN IN [LOCATION]"],
    ["PRESCRIPTION FOR SMITH WAS SENT", "PRESCRIPTION FOR [PERSON] WAS SENT"],
    ["MR. HOLLISTER CALLED", "MR. [PERSON] CALLED"],
    ["PATIENT: JOHN KATO, DOB 1980", "PATIENT: [PERSON], DOB 1980"],
    ["DEAR MR LY", "DEAR MR [PERSON]"],
    ["SEND IT TO JOHN NOW", "SEND IT TO [PERSON] NOW"],
    ["LETTER FROM KING", "LETTER FROM [LOCATION]"],
    ["ADDRESS: 9 STATION ROAD", "ADDRESS: [LOCATION]"],
    ["ADDRESS: 18 THE CRESCENT", "ADDRESS: [LOCATION]"],
    ["DELIVER TO KERKSTRAAT 12", "DELIVER [LOCATION]"],
    ["PICK UP AT 7 OLD MILL ROAD", "PICK UP AT [LOCATION]"],
  ])("still finds the name or place in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "A name after a label for a person is hidden whole" */
  it.each([
    ["NAME: JOHN DOE", "NAME: [PERSON]"],
    ["PATIENT: JANE DOE", "PATIENT: [PERSON]"],
    ["NAME: J. DOE", "NAME: [PERSON]"],
    ["NAME: JOHN VAN DER BERG", "NAME: [PERSON]"],
    ["NAME: JOHN DOE, DOB 1980", "NAME: [PERSON], DOB 1980"],
    ["SURNAME: DOE", "SURNAME: [PERSON]"],
    ["NAME: John Doe", "NAME: [PERSON]"],
  ])("hides the whole name after a label in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "A name after a label for a person is hidden whole" */
  it.each(["NAME: FIELD", "What is the FIELD in this form?", "Fill in the FIELD below"])(
    "keeps the ordinary word after a name label or in a sentence in %s",
    (text) => {
      expect(hidden(text)).toBe(text);
    },
  );

  /** @scenario "A name after a label for a person is hidden whole" */
  it("reads a long text of labelled names no slower than any text", () => {
    const plain = quickestReadOf("Julia Brandt from Rotterdam called about her order. ");

    expect(quickestReadOf("NAME: JOHN DOE. ")).toBeLessThan(12 * plain);
  });

  /** @scenario "Ordinary words in capitals stay readable" */
  it("hides the middle letter of a name in capitals with it", () => {
    expect(hidden("JOHN A SMITH")).toMatch(/^\[[A-Z]+\]$/);
  });

  /** @scenario "Ordinary words in capitals stay readable" */
  it.each(["MARY SATO", "REFUND TO HALL", "SEND IT TO HALL NOW"])(
    "hides the whole name in %s",
    (text) => {
      expect(hidden(text)).not.toMatch(/SATO|HALL/);
    },
  );

  /** @scenario "A surname after initials or a title is found with them" */
  it.each([
    ["J. R. Hollister has not paid yet.", "[PERSON] has not paid yet."],
    ["Written by M. A. Quimby", "Written by [PERSON]"],
    ["Written by D. E. Quimby", "Written by [PERSON]"],
    ['{"patient":"Dr. M. A. Hollister"}', '{"patient":"Dr. M. [PERSON]"}'],
    ["Dr. M. Hollister called.", "Dr. M. [PERSON] called."],
    ["Written by A. Hollister, B. Quimby", "Written by [PERSON], [PERSON]"],
    ['{"patient":"Dr. J. R. Hollister","room":12}', '{"patient":"Dr. [PERSON]","room":12}'],
    ["Please call Mr. Hollister back.", "Please call Mr. [PERSON] back."],
    ["Signed by A. Quimby today.", "Signed by [PERSON] today."],
  ])("hides the surname in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "A surname after initials or a title is found with them" */
  it.each([
    "He served in the U. S. Army for years.",
    "Ask Q. Who is next?",
    "Option A. Configure the server",
    "Choose A. Configure the server",
  ])("keeps %s as sent", (text) => {
    expect(hidden(text)).toBe(text);
  });

  /** @scenario "A surname after initials or a title is found with them" */
  it("keeps a letter that opens an option on its own line", () => {
    const text = "Answer with the letter.\nA. Photosynthesis\nB. Respiration";

    expect(hidden(text)).toContain("\nA. Photosynthesis\n");
  });

  /** @scenario "A surname after initials or a title is found with them" */
  it.each([
    "Which tool? A. Terraform B. Ansible C. Puppet D. Chef",
    "Pick one: A. Terraform B. Ansible",
  ])("reads the letters of a lettered list in %s as no initials", (text) => {
    const out = hidden(text);

    expect(out).not.toContain("[PERSON]");
    for (const option of ["Terraform", "Ansible"]) expect(out).toContain(option);
  });

  /** @scenario "A surname after initials or a title is found with them" */
  it("keeps the word after initials that spell a country code", () => {
    expect(hidden("U. S. Census")).toContain("Census");
  });

  /** @scenario "A surname after initials or a title is found with them" */
  it("reads many blank lines before initials in linear time", () => {
    const text = `prefix${"\n".repeat(64_000)}: J. Hollister`;
    const started = performance.now();

    localNamesIn({ text, segmenter });

    expect(performance.now() - started).toBeLessThan(1_000);
  });

  /** @scenario "The best known places are found wherever they stand" */
  it.each([
    ["She lives in Paris now.", "She lives in [LOCATION] now."],
    ["She lives in Tokyo now.", "She lives in [LOCATION] now."],
    ["She lives in Chicago now.", "She lives in [LOCATION] now."],
    ['{"city":"Tokyo"}', '{"city":"[LOCATION]"}'],
    ['{"country":"Germany"}', '{"country":"[LOCATION]"}'],
    ["Chicago", "[LOCATION]"],
    ['{"city":"Reading"}', '{"city":"[LOCATION]"}'],
    ['{"shipping_city":"Reading"}', '{"shipping_city":"[LOCATION]"}'],
    ['{"city":"New York"}', '{"city":"[LOCATION]"}'],
    ['{"city":"Buenos Aires"}', '{"city":"[LOCATION]"}'],
    ['{"country":"Sri Lanka"}', '{"country":"[LOCATION]"}'],
    ['{"country":"Czech Republic"}', '{"country":"[LOCATION]"}'],
    ['{"shippingCity":"Reading"}', '{"shippingCity":"[LOCATION]"}'],
    ['{"homeCountry":"Reading"}', '{"homeCountry":"[LOCATION]"}'],
    ['{"Shipping-City":"Reading"}', '{"Shipping-City":"[LOCATION]"}'],
    ["New York is nice", "[LOCATION] is nice"],
  ])("hides the place in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });

  /** @scenario "The best known places are found wherever they stand" */
  it.each([
    ['{"history":"Reading"}', '{"history":"Reading"}'],
    ['{"report":"Reading"}', '{"report":"Reading"}'],
    ['{"button":"Save"}', '{"button":"Save"}'],
    ['{"historyId":"Reading"}', '{"historyId":"Reading"}'],
    ['{"buttonText":"Reading"}', '{"buttonText":"Reading"}'],
    ['{"city":"London"} The skill is "Reading".', '{"city":"[LOCATION]"} The skill is "Reading".'],
  ])("keeps a place word outside a field for a place in %s", (text, expected) => {
    expect(hidden(text)).toBe(expected);
  });
});
