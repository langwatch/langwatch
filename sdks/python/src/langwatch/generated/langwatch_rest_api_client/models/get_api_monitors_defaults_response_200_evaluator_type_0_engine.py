from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_kind import (
    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind,
)
from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_question_kinds_item import (
    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineQuestionKindsItem,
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
        question_kinds (list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineQuestionKindsItem] | Unset):
    """

    kind: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind
    model: str | Unset = UNSET
    prompt: str | Unset = UNSET
    questions: int | Unset = UNSET
    question_kinds: list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineQuestionKindsItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind.value

        model = self.model

        prompt = self.prompt

        questions = self.questions

        question_kinds: list[str] | Unset = UNSET
        if not isinstance(self.question_kinds, Unset):
            question_kinds = []
            for question_kinds_item_data in self.question_kinds:
                question_kinds_item = question_kinds_item_data.value
                question_kinds.append(question_kinds_item)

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
        if question_kinds is not UNSET:
            field_dict["questionKinds"] = question_kinds

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind(d.pop("kind"))

        model = d.pop("model", UNSET)

        prompt = d.pop("prompt", UNSET)

        questions = d.pop("questions", UNSET)

        _question_kinds = d.pop("questionKinds", UNSET)
        question_kinds: list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineQuestionKindsItem] | Unset = UNSET
        if _question_kinds is not UNSET:
            question_kinds = []
            for question_kinds_item_data in _question_kinds:
                question_kinds_item = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineQuestionKindsItem(
                    question_kinds_item_data
                )

                question_kinds.append(question_kinds_item)

        get_api_monitors_defaults_response_200_evaluator_type_0_engine = cls(
            kind=kind,
            model=model,
            prompt=prompt,
            questions=questions,
            question_kinds=question_kinds,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine
