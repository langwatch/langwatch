from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_kind import (
    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0Engine")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0Engine:
    """The engine to send to POST /api/v1/monitors/estimate to price it.

    Attributes:
        kind (GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind):
        model (str | Unset):
        prompt (str | Unset):
        questions (int | Unset):
    """

    kind: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind
    model: str | Unset = UNSET
    prompt: str | Unset = UNSET
    questions: int | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind.value

        model = self.model

        prompt = self.prompt

        questions = self.questions

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
            }
        )
        if model is not UNSET:
            field_dict["model"] = model
        if prompt is not UNSET:
            field_dict["prompt"] = prompt
        if questions is not UNSET:
            field_dict["questions"] = questions

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind(d.pop("kind"))

        model = d.pop("model", UNSET)

        prompt = d.pop("prompt", UNSET)

        questions = d.pop("questions", UNSET)

        get_api_monitors_defaults_response_200_evaluator_type_0_engine = cls(
            kind=kind,
            model=model,
            prompt=prompt,
            questions=questions,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine
