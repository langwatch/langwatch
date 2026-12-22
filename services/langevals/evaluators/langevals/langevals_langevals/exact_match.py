import json
from collections.abc import Callable
from typing import Any, Optional
from langevals_core.base_evaluator import (
    BaseEvaluator,
    EvaluatorEntry,
    EvaluationResult,
    EvaluatorSettings,
    SingleEvaluationResult,
)
from pydantic import Field


class ExactMatchSettings(EvaluatorSettings):
    case_sensitive: bool = Field(
        default=False,
        description="True if the comparison should be case-sensitive, False otherwise",
    )
    trim_whitespace: bool = Field(
        default=True,
        description="True if the comparison should trim whitespace, False otherwise",
    )
    remove_punctuation: bool = Field(
        default=True,
        description="True if the comparison should remove punctuation, False otherwise",
    )


class ExactMatchResult(EvaluationResult):
    passed: Optional[bool] = Field(
        default=True,
        description="True if the output matched the expected_output exactly, False otherwise",
    )


class ExactMatchEntry(EvaluatorEntry):
    # Both sides are required: an entry missing either one compares empty to
    # empty and reports a pass, which reads as a correct answer everywhere the
    # score is aggregated.
    output: str
    expected_output: str


class ExactMatchEvaluator(
    BaseEvaluator[ExactMatchEntry, ExactMatchSettings, ExactMatchResult]
):
    """
    A simple evaluator that checks if the output matches the expected_output exactly.
    """

    name = "Exact Match Evaluator"
    category = "quality"
    default_settings = ExactMatchSettings()
    is_guardrail = False

    def evaluate(self, entry: ExactMatchEntry) -> SingleEvaluationResult:
        output_text = entry.output or ""
        expected_output_text = entry.expected_output or ""

        output_value = _structured(output_text)
        expected_value = _structured(expected_output_text)
        if output_value is not _NOT_STRUCTURED and expected_value is not _NOT_STRUCTURED:
            # A JSON object or array is compared by value, never as text: the
            # text transforms drop the decimal point (499.5 vs 49.95) and the
            # stored JSON is compact while the expected one may be indented.
            # String values still follow the case, trim and punctuation settings.
            passed = _json_equal(output_value, expected_value, self._normalise)
            return ExactMatchResult(
                score=1 if passed else 0,
                passed=passed,
                details=(
                    f"{output_text} == {expected_output_text}"
                    if passed
                    else f"Expected the JSON value:\n\t{output_text}\n\nTo be equal to:\n\t{expected_output_text}"
                ),
            )

        if self.is_float(output_text) and self.is_float(expected_output_text):
            passed = float(output_text) == float(expected_output_text)
            return ExactMatchResult(
                score=1 if passed else 0,
                passed=passed,
                details=f'{output_text} == {expected_output_text}' if passed else f'Expected {output_text} to be equal to {expected_output_text}',
            )

        # Recover the underlying value on each side (json.loads recovers
        # bools and numbers from their string-coerced form) and compare with
        # ECMA 7.2.13 loose semantics. An upstream evaluator that emits
        # `passed: true` then surfaces as the string "true" through the
        # coercion layer — without this layer it would mismatch a dataset
        # golden of "1". The transform chain (trim/punct/case) is left for
        # the genuinely-text-vs-text case so unrelated strings never collide.
        if _js_loose_equal(output_text, expected_output_text):
            return ExactMatchResult(
                score=1,
                passed=True,
                details=f'{output_text} == {expected_output_text}',
            )

        output_text = self._normalise(output_text)
        expected_output_text = self._normalise(expected_output_text)

        passed = output_text == expected_output_text

        return ExactMatchResult(score=1 if passed else 0, passed=passed, details=f'{output_text} == {expected_output_text}' if passed else f'Expected:\n\t"{output_text}"\n\nTo be exactly equal to:\n\t"{expected_output_text}"')

    def _normalise(self, text: str) -> str:
        """The text after the trim, punctuation and case settings."""
        if self.settings.trim_whitespace:
            text = text.strip()
        if self.settings.remove_punctuation:
            text = "".join(char for char in text if char.isalnum() or char.isspace())
        if not self.settings.case_sensitive:
            text = text.lower()
        return text

    def is_float(self, text: str) -> bool:
        try:
            float(text)
        except ValueError:
            return False
        return True


_NOT_STRUCTURED = object()


def _structured(text: str) -> Any:
    """The JSON object or array the text holds, else `_NOT_STRUCTURED`."""
    try:
        value = json.loads(text, parse_constant=_reject_constant)
    except (json.JSONDecodeError, ValueError, TypeError, RecursionError):
        return _NOT_STRUCTURED
    return value if isinstance(value, (list, dict)) else _NOT_STRUCTURED


def _reject_constant(name: str) -> Any:
    """NaN and Infinity are not JSON, and NaN never equals itself: leave them to the text path."""
    raise ValueError(f"not a JSON value: {name}")


def _json_equal(left: Any, right: Any, normalise: Callable[[str], str]) -> bool:
    """Deep equality where a boolean never equals a number, 1 equals 1.0 and
    strings compare after `normalise`.

    Walks an explicit stack, so deeply nested values never hit the recursion limit.
    """
    if left is _NOT_STRUCTURED or right is _NOT_STRUCTURED:
        return False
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


def _try_json(text: str) -> Any:
    """
    Recover a scalar's underlying value from its string-coerced form.

    The coercion layer (TS routes + nlpgo + python NLP autoparse) hands the
    scorer JSON-canonical strings: 'true' / 'false' for booleans, '42' /
    '0.5' for numbers, raw text otherwise. json.loads inverts that mapping
    exactly so the scorer can compare types semantically, falling back to
    the original string when the value is plain prose.
    """
    if not isinstance(text, str):
        return text
    try:
        return json.loads(text)
    except (json.JSONDecodeError, ValueError, TypeError, RecursionError):
        return text


def _js_loose_equal(a: str, b: str) -> bool:
    """
    ECMA 7.2.13 abstract equality, scoped to the scalar types the scorer can
    receive (string, bool, number). Returns False for any pair that needs
    the existing transform-chain fall-through (two free-form strings, a
    non-scalar, or a type pairing where ECMA would say not-equal).
    """
    left = _try_json(a)
    right = _try_json(b)

    if isinstance(left, (list, dict)) or isinstance(right, (list, dict)):
        return False

    left_num = _to_number(left)
    right_num = _to_number(right)
    if left_num is not None and right_num is not None:
        return left_num == right_num

    return False


def _to_number(value: Any) -> Optional[float]:
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value)
        except ValueError:
            return None
    return None
