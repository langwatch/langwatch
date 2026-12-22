from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_200_type_2_kind import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2Kind,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2")


@_attrs_define
class PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2:
    """
    Attributes:
        status (Literal['error']):
        error_type (Literal['EVALUATOR_ERROR']): Constant: the evaluator's own type is not exposed
        details (str): The evaluator's message, with known provider key formats and the value after an api key, access
            key, secret, token or password label redacted
        kind (PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2Kind | Unset): Why the evaluator could not
            run, as a stable code
        hint (str | Unset): What to do about it
        passed (bool | Unset): In guardrail mode, true so a failure does not block; false for PII detection, which never
            lets an unchecked text through
    """

    status: Literal["error"]
    error_type: Literal["EVALUATOR_ERROR"]
    details: str
    kind: PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2Kind | Unset = UNSET
    hint: str | Unset = UNSET
    passed: bool | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        status = self.status

        error_type = self.error_type

        details = self.details

        kind: str | Unset = UNSET
        if not isinstance(self.kind, Unset):
            kind = self.kind.value

        hint = self.hint

        passed = self.passed

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "status": status,
                "error_type": error_type,
                "details": details,
            }
        )
        if kind is not UNSET:
            field_dict["kind"] = kind
        if hint is not UNSET:
            field_dict["hint"] = hint
        if passed is not UNSET:
            field_dict["passed"] = passed

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        status = cast(Literal["error"], d.pop("status"))
        if status != "error":
            raise ValueError(f"status must match const 'error', got '{status}'")

        error_type = cast(Literal["EVALUATOR_ERROR"], d.pop("error_type"))
        if error_type != "EVALUATOR_ERROR":
            raise ValueError(f"error_type must match const 'EVALUATOR_ERROR', got '{error_type}'")

        details = d.pop("details")

        _kind = d.pop("kind", UNSET)
        kind: PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2Kind | Unset
        if isinstance(_kind, Unset):
            kind = UNSET
        else:
            kind = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse200Type2Kind(_kind)

        hint = d.pop("hint", UNSET)

        passed = d.pop("passed", UNSET)

        post_api_evaluations_by_evaluator_by_subpath_evaluate_response_200_type_2 = cls(
            status=status,
            error_type=error_type,
            details=details,
            kind=kind,
            hint=hint,
            passed=passed,
        )

        post_api_evaluations_by_evaluator_by_subpath_evaluate_response_200_type_2.additional_properties = d
        return post_api_evaluations_by_evaluator_by_subpath_evaluate_response_200_type_2

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
