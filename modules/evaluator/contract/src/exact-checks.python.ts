/**
 * The Python of each exact check, below the constants its settings become (ADR-287). A program is
 * read and edited by people once its evaluator is saved as code, so it holds only its own check.
 */

export type ExactCheckPython = Readonly<{ imports: string; body: string }>;

export const EXACT_MATCH_CODE: ExactCheckPython = {
  imports: "import json\n",
  body: String.raw`def normalise(text):
    if TRIM_WHITESPACE:
        text = text.strip()
    if REMOVE_PUNCTUATION:
        text = "".join(char for char in text if char.isalnum() or char.isspace())
    if not CASE_SENSITIVE:
        text = text.lower()
    return text


def reject_constant(name):
    # NaN and Infinity are not JSON, and NaN never equals itself.
    raise ValueError(f"not a JSON value: {name}")


def is_json_structure(text):
    try:
        value = json.loads(text, parse_constant=reject_constant)
    except (ValueError, RecursionError):
        return False, None
    return isinstance(value, (list, dict)), value


def json_equal(left, right):
    # An explicit stack, so deeply nested values never hit the recursion limit.
    pending = [(left, right)]
    while pending:
        a, b = pending.pop()
        if isinstance(a, bool) or isinstance(b, bool):
            if not (isinstance(a, bool) and isinstance(b, bool) and a == b):
                return False
        elif isinstance(a, (int, float)) and isinstance(b, (int, float)):
            if a != b:
                return False
        elif isinstance(a, dict) and isinstance(b, dict):
            if a.keys() != b.keys():
                return False
            pending.extend((a[key], b[key]) for key in a)
        elif isinstance(a, list) and isinstance(b, list):
            if len(a) != len(b):
                return False
            pending.extend(zip(a, b))
        elif isinstance(a, str) and isinstance(b, str):
            if normalise(a) != normalise(b):
                return False
        elif not (type(a) is type(b) and a == b):
            return False
    return True


def is_number(text):
    try:
        float(text)
    except ValueError:
        return False
    return True


def number_of(text):
    # The number a scalar stands for: true is 1, false is 0, "42" is 42. None for other text.
    try:
        value = json.loads(text)
    except (ValueError, RecursionError):
        value = text
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str) and is_number(value):
        return float(value)
    return None


def answer(passed, equal, different):
    return {
        "passed": passed,
        "score": 1 if passed else 0,
        "details": equal if passed else different,
    }


class Code:
    def __call__(self, output: str, expected_output: str):
        equal = f"{output} == {expected_output}"

        # A JSON object or list is compared by value, never as text.
        output_is_json, output_value = is_json_structure(output)
        expected_is_json, expected_value = is_json_structure(expected_output)
        if output_is_json and expected_is_json:
            return answer(
                json_equal(output_value, expected_value),
                equal,
                f"Expected the JSON value:\n\t{output}\n\nTo be equal to:\n\t{expected_output}",
            )

        if is_number(output) and is_number(expected_output):
            return answer(
                float(output) == float(expected_output),
                equal,
                f"Expected {output} to be equal to {expected_output}",
            )

        left, right = number_of(output), number_of(expected_output)
        if left is not None and right is not None and left == right:
            return answer(True, equal, "")

        output, expected_output = normalise(output), normalise(expected_output)
        return answer(
            output == expected_output,
            f"{output} == {expected_output}",
            f'Expected:\n\t"{output}"\n\nTo be exactly equal to:\n\t"{expected_output}"',
        )
`,
};

export const BASIC_CHECK_CODE: ExactCheckPython = {
  imports: "import re\n",
  body: String.raw`def holds(rule, value, text):
    if rule == "contains":
        return value in text
    if rule == "not_contains":
        return value not in text
    if rule == "matches_regex":
        return bool(re.search(value, text, re.MULTILINE))
    return not re.search(value, text, re.MULTILINE)


class Code:
    def __call__(self, input: str, output: str):
        if not RULES:
            return {"passed": False, "score": 0, "details": "No rules were defined"}

        for item in RULES:
            field, rule, value = item["field"], item["rule"], item["value"]
            text = input if field == "input" else output
            if not holds(rule, value, text):
                return {
                    "passed": False,
                    "score": 0,
                    "details": f'Rule {rule} "{value}" failed for {field} "{text}"',
                }

        return {"passed": True, "score": 1}
`,
};

export const COMPETITOR_BLOCKLIST_CODE: ExactCheckPython = {
  imports: "import re\n",
  body: String.raw`class Code:
    def __call__(self, input: str, output: str):
        pattern = re.compile("|".join(re.escape(name) for name in COMPETITORS), re.IGNORECASE)
        mentioned = pattern.findall(input or " ") + pattern.findall(output or " ")
        if not mentioned:
            return {"passed": True, "score": 0}

        return {
            "passed": False,
            "score": len(mentioned),
            "details": "Competitors mentioned: " + ", ".join(mentioned),
        }
`,
};

const whitespaceOnly = (format: string): string => `        if not output.strip():
            return invalid("Invalid ${format}: the output is only whitespace")
`;

const INVALID = `def invalid(details):
    return {"passed": False, "score": 0, "details": details}


class Code:
    def __call__(self, output: str):
`;

const VALID = `
        return {"passed": True, "score": 1}
`;

type Format = "json" | "markdown" | "python" | "sql";

export const VALID_FORMAT_CODE: Readonly<Record<Format, ExactCheckPython>> = {
  json: {
    imports: "import json\n",
    body: `${INVALID}${whitespaceOnly("json")}
        try:
            value = json.loads(output)
        except json.JSONDecodeError as error:
            return invalid(f"Invalid JSON: {error}")

        if JSON_SCHEMA:
            from jsonschema import ValidationError, validate

            try:
                schema = json.loads(JSON_SCHEMA)
            except Exception as error:
                raise ValueError(f"Invalid JSON Schema: {error}")
            try:
                validate(instance=value, schema=schema)
            except ValidationError as error:
                return invalid(f"JSON Schema validation failed: {error}")
${VALID}`,
  },
  markdown: {
    imports: "import markdown\n",
    body: String.raw`${INVALID}${whitespaceOnly("markdown")}
        try:
            html = markdown.markdown(output)
        except Exception as error:
            return invalid(f"Invalid Markdown: {error}")

        # Text that comes out as it went in, paragraphs aside, has no markdown in it.
        plain = html.replace("<p>", "").replace("</p>", "").replace("\n", "").strip()
        if output.replace("\n", "").strip() == plain:
            return {
                "passed": False,
                "details": "No markdown elements found. Text should contain markdown formatting like headers (#), bold (**), lists, etc.",
            }
${VALID}`,
  },
  python: {
    imports: "import ast\n",
    body: `${INVALID}${whitespaceOnly("python")}
        try:
            module = ast.parse(output)
        except Exception as error:
            return invalid(f"Invalid Python: {error}")

        if not module.body:
            return invalid("Invalid Python: no code, only comments")
${VALID}`,
  },
  sql: {
    imports: "import json\n\nimport sqlglot\n",
    body: `def is_json(text):
    try:
        json.loads(text)
    except Exception:
        return False
    return True


${INVALID}${whitespaceOnly("sql")}
        if is_json(output):
            return {
                "passed": False,
                "details": "Invalid SQL: Detected JSON instead of SQL string",
            }

        try:
            statements = sqlglot.parse(output)
        except Exception as error:
            return invalid(f"Invalid SQL: {error}")

        if not any(statement is not None for statement in statements):
            return invalid("Invalid SQL: no statement, only comments")
${VALID}`,
  },
};
