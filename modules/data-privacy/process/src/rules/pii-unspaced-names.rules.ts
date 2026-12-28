/**
 * Chinese names in a text: a common surname and the one or two characters after it that belong to
 * no other word. Foreign names in Chinese, and places, are not found.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import type { TextRange } from "./pii-name-rule.rules.ts";
import { mergedRanges } from "./pii-read-around.rules.ts";

const SURNAMES: ReadonlySet<string> = new Set(
  "王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾萧肖田董袁潘蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤張劉陳楊黃趙吳孫馬鄭謝許韓馮鄧蕭葉蘇魏呂盧鍾譚陸",
);

/** Characters that stand alone as words of grammar, and so end a name. */
const GRAMMAR: ReadonlySet<string> = new Set(
  "的了是在和与有为也就都而及或被把从到对这那其之以于等中上下个们年月日后前将又还很最不没说会能可让给向由所者",
);

const TITLE = /^(?:先生|女士|小姐|教授|医生|老师|同学|经理|主任|博士|护士|太太)/;
const HAN_RUN = /\p{Script=Han}{2,}/gu;
const LONGEST_GIVEN_NAME = 2;
/** The splitter knows some well-known names whole. Two characters are as often a job: 高级经理. */
const WHOLE_NAME = 3;

/** "我叫", "姓名：": what says that a name follows. */
const INTRODUCED =
  /(?:我叫|名字是|名字叫|名叫|姓名[:：]\s?|联系人[:：]\s?)(\p{Script=Han}{2,3})(?!\p{Script=Han})/gu;

/** Surnames that also start ordinary words: high, white, gold, yellow. */
const WORD_STARTS: ReadonlySet<string> = new Set("高白金黄");

/** "Name: 王小明" and `"name":"王小明"`: such a label can also stand before an ordinary word. */
const LABELLED =
  /(?<![\p{L}_-] ?)(?:full name|name|customer|contact(?: person)?|client|patient)\\*"?\s?[:：]\s?(?:\\*")?(\p{Script=Han}{2,3})(?!\p{Script=Han})/giu;

export function chineseNamesIn({
  text,
  segmenter,
}: {
  text: string;
  /** Splits Chinese into words. */
  segmenter: Intl.Segmenter;
}): TextRange[] {
  const labelled = Array.from(text.matchAll(LABELLED)).filter(({ 1: name = "" }) =>
    isLabelledName({ name, segmenter }),
  );
  const introduced = [...text.matchAll(INTRODUCED), ...labelled].map(
    ({ 0: whole, 1: name = "", index }) => ({
      start: index + whole.length - name.length,
      end: index + whole.length,
    }),
  );
  const listed = Array.from(text.matchAll(HAN_RUN)).flatMap((run) =>
    namesInRun({ run: run[0], segmenter }).map(({ start, end }) => ({
      start: run.index + start,
      end: run.index + end,
    })),
  );
  return mergedRanges([...introduced, ...listed]);
}

/** "王小明" is split into a surname and a given name, while "高血压" (high blood pressure) is a word. */
function isLabelledName({ name, segmenter }: { name: string; segmenter: Intl.Segmenter }): boolean {
  const [surname = "", given = ""] = Array.from(segmenter.segment(name), (part) => part.segment);
  if (!SURNAMES.has(surname) || WORD_STARTS.has(surname)) return false;
  return given.length === LONGEST_GIVEN_NAME;
}

/** The word splitter knows no names, so it cuts one into its characters. */
function namesInRun({ run, segmenter }: { run: string; segmenter: Intl.Segmenter }): TextRange[] {
  const parts = Array.from(segmenter.segment(run), ({ segment }) => segment);
  const names: TextRange[] = [];
  let start = 0;
  let next = 0;
  while (next < parts.length) {
    const part = parts[next] ?? "";
    next += 1;
    let end = start + part.length;
    if (isWholeNameBeforeTitle({ part, after: run.slice(end) })) names.push({ start, end });
    const following = parts.slice(next, next + LONGEST_GIVEN_NAME);
    // "向" of "向王小明先生" is a word of its own: the name starts at the next character.
    const isWord = opensTitledName({ parts: following, after: run.slice(end) });
    if (SURNAMES.has(part) && !isWord) {
      const single = givenNameOf(following);
      const given = single || givenNameBeforeTitle({ part: parts[next], after: run.slice(end) });
      end += given.length;
      next += single.length || (given ? 1 : 0);
      if (given.length > 0 || TITLE.test(run.slice(end))) names.push({ start, end });
    }
    start = end;
  }
  return names;
}

/** Whether the parts start with a surname, a given name kept as one word, and a title. */
function opensTitledName({ parts, after }: { parts: readonly string[]; after: string }): boolean {
  const [surname = "", part] = parts;
  if (!SURNAMES.has(surname)) return false;
  return givenNameBeforeTitle({ part, after: after.slice(surname.length) }) !== "";
}

function isWholeNameBeforeTitle({ part, after }: { part: string; after: string }): boolean {
  return part.length === WHOLE_NAME && SURNAMES.has(part[0] ?? "") && TITLE.test(after);
}

/** "小明" in "王小明先生": two characters the splitter kept as one word, with a title after them. */
function givenNameBeforeTitle({ part = "", after }: { part?: string; after: string }): string {
  const isGiven = part.length === LONGEST_GIVEN_NAME && !TITLE.test(part);
  return isGiven && TITLE.test(after.slice(part.length)) ? part : "";
}

function givenNameOf(parts: readonly string[]): string {
  const other = parts.findIndex((part) => part.length !== 1 || GRAMMAR.has(part));
  return parts.slice(0, other === -1 ? parts.length : other).join("");
}
