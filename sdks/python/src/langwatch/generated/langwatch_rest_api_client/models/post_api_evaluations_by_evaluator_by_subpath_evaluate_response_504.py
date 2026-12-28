from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_504_fault import (
    PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Fault,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_504_meta import (
        PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Meta,
    )
    from ..models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_504_trace import (
        PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Trace,
    )


T = TypeVar("T", bound="PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504")


@_attrs_define
class PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504:
    """
    Attributes:
        type_ (str):
        code (str):
        message (str):
        retryable (bool):
        meta (PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Meta | Unset):
        trace_id (str | Unset):
        span_id (str | Unset):
        trace (PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Trace | Unset):
        tips (list[str] | Unset):
        docs_url (str | Unset):
        fault (PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Fault | Unset):
        reasons (list[Any] | Unset):
        passed (bool | Unset): Guardrail calls only: false, as for any guardrail whose evaluator ran out of time
    """

    type_: str
    code: str
    message: str
    retryable: bool
    meta: PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Meta | Unset = UNSET
    trace_id: str | Unset = UNSET
    span_id: str | Unset = UNSET
    trace: PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Trace | Unset = UNSET
    tips: list[str] | Unset = UNSET
    docs_url: str | Unset = UNSET
    fault: PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Fault | Unset = UNSET
    reasons: list[Any] | Unset = UNSET
    passed: bool | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        type_ = self.type_

        code = self.code

        message = self.message

        retryable = self.retryable

        meta: dict[str, Any] | Unset = UNSET
        if not isinstance(self.meta, Unset):
            meta = self.meta.to_dict()

        trace_id = self.trace_id

        span_id = self.span_id

        trace: dict[str, Any] | Unset = UNSET
        if not isinstance(self.trace, Unset):
            trace = self.trace.to_dict()

        tips: list[str] | Unset = UNSET
        if not isinstance(self.tips, Unset):
            tips = self.tips

        docs_url = self.docs_url

        fault: str | Unset = UNSET
        if not isinstance(self.fault, Unset):
            fault = self.fault.value

        reasons: list[Any] | Unset = UNSET
        if not isinstance(self.reasons, Unset):
            reasons = self.reasons

        passed = self.passed

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "type": type_,
                "code": code,
                "message": message,
                "retryable": retryable,
            }
        )
        if meta is not UNSET:
            field_dict["meta"] = meta
        if trace_id is not UNSET:
            field_dict["trace_id"] = trace_id
        if span_id is not UNSET:
            field_dict["span_id"] = span_id
        if trace is not UNSET:
            field_dict["trace"] = trace
        if tips is not UNSET:
            field_dict["tips"] = tips
        if docs_url is not UNSET:
            field_dict["docs_url"] = docs_url
        if fault is not UNSET:
            field_dict["fault"] = fault
        if reasons is not UNSET:
            field_dict["reasons"] = reasons
        if passed is not UNSET:
            field_dict["passed"] = passed

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_504_meta import (
            PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Meta,
        )
        from ..models.post_api_evaluations_by_evaluator_by_subpath_evaluate_response_504_trace import (
            PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Trace,
        )

        d = dict(src_dict)
        type_ = d.pop("type")

        code = d.pop("code")

        message = d.pop("message")

        retryable = d.pop("retryable")

        _meta = d.pop("meta", UNSET)
        meta: PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Meta | Unset
        if isinstance(_meta, Unset):
            meta = UNSET
        else:
            meta = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Meta.from_dict(_meta)

        trace_id = d.pop("trace_id", UNSET)

        span_id = d.pop("span_id", UNSET)

        _trace = d.pop("trace", UNSET)
        trace: PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Trace | Unset
        if isinstance(_trace, Unset):
            trace = UNSET
        else:
            trace = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Trace.from_dict(_trace)

        tips = cast(list[str], d.pop("tips", UNSET))

        docs_url = d.pop("docs_url", UNSET)

        _fault = d.pop("fault", UNSET)
        fault: PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Fault | Unset
        if isinstance(_fault, Unset):
            fault = UNSET
        else:
            fault = PostApiEvaluationsByEvaluatorBySubpathEvaluateResponse504Fault(_fault)

        reasons = cast(list[Any], d.pop("reasons", UNSET))

        passed = d.pop("passed", UNSET)

        post_api_evaluations_by_evaluator_by_subpath_evaluate_response_504 = cls(
            type_=type_,
            code=code,
            message=message,
            retryable=retryable,
            meta=meta,
            trace_id=trace_id,
            span_id=span_id,
            trace=trace,
            tips=tips,
            docs_url=docs_url,
            fault=fault,
            reasons=reasons,
            passed=passed,
        )

        post_api_evaluations_by_evaluator_by_subpath_evaluate_response_504.additional_properties = d
        return post_api_evaluations_by_evaluator_by_subpath_evaluate_response_504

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
