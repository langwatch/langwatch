from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_kind import (
    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind,
)
from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_result_type import (
    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineResultType,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_categories_item import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineCategoriesItem,
    )
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_0 import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0,
    )
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_1 import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1,
    )
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_2 import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2,
    )
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_range import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineRange,
    )
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_reasons_item import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineReasonsItem,
    )


T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0Engine")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0Engine:
    """The engine to send to POST /api/v1/monitors/estimate to price it.

    Attributes:
        kind (GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind):
        model (str | Unset):
        prompt (str | Unset):
        questions (int | Unset): How many questions a Decision model asks: the verdict, its extra questions and a
            reason. One that extraQuestions and reasons do not name is priced with the prompt as its text.
        result_type (GetApiMonitorsDefaultsResponse200EvaluatorType0EngineResultType | Unset): What a Decision model's
            verdict question answers; absent, pass or fail.
        range_ (GetApiMonitorsDefaultsResponse200EvaluatorType0EngineRange | Unset): A score verdict's lowest and
            highest score; unset, a bound reads as 0 or 1.
        categories (list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineCategoriesItem] | Unset): A category
            verdict's answers.
        extra_questions (list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0 |
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1 |
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2] | Unset): The questions a Decision
            model asks beside its verdict, each in its own words.
        reasons (list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineReasonsItem] | Unset): The reasons a Decision
            model picks from when the check fails.
        examples_bytes (int | Unset): The size in bytes of the corrected examples the judge reads before each result; it
            adds to every call's cost.
    """

    kind: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind
    model: str | Unset = UNSET
    prompt: str | Unset = UNSET
    questions: int | Unset = UNSET
    result_type: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineResultType | Unset = UNSET
    range_: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineRange | Unset = UNSET
    categories: list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineCategoriesItem] | Unset = UNSET
    extra_questions: (
        list[
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0
            | GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1
            | GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2
        ]
        | Unset
    ) = UNSET
    reasons: list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineReasonsItem] | Unset = UNSET
    examples_bytes: int | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_0 import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0,
        )
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_1 import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1,
        )

        kind = self.kind.value

        model = self.model

        prompt = self.prompt

        questions = self.questions

        result_type: str | Unset = UNSET
        if not isinstance(self.result_type, Unset):
            result_type = self.result_type.value

        range_: dict[str, Any] | Unset = UNSET
        if not isinstance(self.range_, Unset):
            range_ = self.range_.to_dict()

        categories: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.categories, Unset):
            categories = []
            for categories_item_data in self.categories:
                categories_item = categories_item_data.to_dict()
                categories.append(categories_item)

        extra_questions: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.extra_questions, Unset):
            extra_questions = []
            for extra_questions_item_data in self.extra_questions:
                extra_questions_item: dict[str, Any]
                if isinstance(
                    extra_questions_item_data,
                    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0,
                ):
                    extra_questions_item = extra_questions_item_data.to_dict()
                elif isinstance(
                    extra_questions_item_data,
                    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1,
                ):
                    extra_questions_item = extra_questions_item_data.to_dict()
                else:
                    extra_questions_item = extra_questions_item_data.to_dict()

                extra_questions.append(extra_questions_item)

        reasons: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.reasons, Unset):
            reasons = []
            for reasons_item_data in self.reasons:
                reasons_item = reasons_item_data.to_dict()
                reasons.append(reasons_item)

        examples_bytes = self.examples_bytes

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
        if result_type is not UNSET:
            field_dict["resultType"] = result_type
        if range_ is not UNSET:
            field_dict["range"] = range_
        if categories is not UNSET:
            field_dict["categories"] = categories
        if extra_questions is not UNSET:
            field_dict["extraQuestions"] = extra_questions
        if reasons is not UNSET:
            field_dict["reasons"] = reasons
        if examples_bytes is not UNSET:
            field_dict["examplesBytes"] = examples_bytes

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_categories_item import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineCategoriesItem,
        )
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_0 import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0,
        )
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_1 import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1,
        )
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_extra_questions_item_type_2 import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2,
        )
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_range import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineRange,
        )
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine_reasons_item import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineReasonsItem,
        )

        d = dict(src_dict)
        kind = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineKind(d.pop("kind"))

        model = d.pop("model", UNSET)

        prompt = d.pop("prompt", UNSET)

        questions = d.pop("questions", UNSET)

        _result_type = d.pop("resultType", UNSET)
        result_type: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineResultType | Unset
        if isinstance(_result_type, Unset):
            result_type = UNSET
        else:
            result_type = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineResultType(_result_type)

        _range_ = d.pop("range", UNSET)
        range_: GetApiMonitorsDefaultsResponse200EvaluatorType0EngineRange | Unset
        if isinstance(_range_, Unset):
            range_ = UNSET
        else:
            range_ = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineRange.from_dict(_range_)

        _categories = d.pop("categories", UNSET)
        categories: list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineCategoriesItem] | Unset = UNSET
        if _categories is not UNSET:
            categories = []
            for categories_item_data in _categories:
                categories_item = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineCategoriesItem.from_dict(
                    categories_item_data
                )

                categories.append(categories_item)

        _extra_questions = d.pop("extraQuestions", UNSET)
        extra_questions: (
            list[
                GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0
                | GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1
                | GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2
            ]
            | Unset
        ) = UNSET
        if _extra_questions is not UNSET:
            extra_questions = []
            for extra_questions_item_data in _extra_questions:

                def _parse_extra_questions_item(
                    data: object,
                ) -> (
                    GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0
                    | GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1
                    | GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2
                ):
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        extra_questions_item_type_0 = (
                            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType0.from_dict(data)
                        )

                        return extra_questions_item_type_0
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        extra_questions_item_type_1 = (
                            GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType1.from_dict(data)
                        )

                        return extra_questions_item_type_1
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    if not isinstance(data, dict):
                        raise TypeError()
                    extra_questions_item_type_2 = (
                        GetApiMonitorsDefaultsResponse200EvaluatorType0EngineExtraQuestionsItemType2.from_dict(data)
                    )

                    return extra_questions_item_type_2

                extra_questions_item = _parse_extra_questions_item(extra_questions_item_data)

                extra_questions.append(extra_questions_item)

        _reasons = d.pop("reasons", UNSET)
        reasons: list[GetApiMonitorsDefaultsResponse200EvaluatorType0EngineReasonsItem] | Unset = UNSET
        if _reasons is not UNSET:
            reasons = []
            for reasons_item_data in _reasons:
                reasons_item = GetApiMonitorsDefaultsResponse200EvaluatorType0EngineReasonsItem.from_dict(
                    reasons_item_data
                )

                reasons.append(reasons_item)

        examples_bytes = d.pop("examplesBytes", UNSET)

        get_api_monitors_defaults_response_200_evaluator_type_0_engine = cls(
            kind=kind,
            model=model,
            prompt=prompt,
            questions=questions,
            result_type=result_type,
            range_=range_,
            categories=categories,
            extra_questions=extra_questions,
            reasons=reasons,
            examples_bytes=examples_bytes,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0_engine
