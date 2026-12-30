from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_evaluators_templates_response_200_item_judge_type_1_result_type import (
    GetApiEvaluatorsTemplatesResponse200ItemJudgeType1ResultType,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_evaluators_templates_response_200_item_judge_type_1_categories_item import (
        GetApiEvaluatorsTemplatesResponse200ItemJudgeType1CategoriesItem,
    )


T = TypeVar("T", bound="GetApiEvaluatorsTemplatesResponse200ItemJudgeType1")


@_attrs_define
class GetApiEvaluatorsTemplatesResponse200ItemJudgeType1:
    """
    Attributes:
        engine (Literal['decision']):
        result_type (GetApiEvaluatorsTemplatesResponse200ItemJudgeType1ResultType):
        prompt (str):
        categories (list[GetApiEvaluatorsTemplatesResponse200ItemJudgeType1CategoriesItem] | Unset):
        fail_on (list[str] | Unset):
        reasons (list[str] | Unset):
    """

    engine: Literal["decision"]
    result_type: GetApiEvaluatorsTemplatesResponse200ItemJudgeType1ResultType
    prompt: str
    categories: list[GetApiEvaluatorsTemplatesResponse200ItemJudgeType1CategoriesItem] | Unset = UNSET
    fail_on: list[str] | Unset = UNSET
    reasons: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        engine = self.engine

        result_type = self.result_type.value

        prompt = self.prompt

        categories: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.categories, Unset):
            categories = []
            for categories_item_data in self.categories:
                categories_item = categories_item_data.to_dict()
                categories.append(categories_item)

        fail_on: list[str] | Unset = UNSET
        if not isinstance(self.fail_on, Unset):
            fail_on = self.fail_on

        reasons: list[str] | Unset = UNSET
        if not isinstance(self.reasons, Unset):
            reasons = self.reasons

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "engine": engine,
                "resultType": result_type,
                "prompt": prompt,
            }
        )
        if categories is not UNSET:
            field_dict["categories"] = categories
        if fail_on is not UNSET:
            field_dict["failOn"] = fail_on
        if reasons is not UNSET:
            field_dict["reasons"] = reasons

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_evaluators_templates_response_200_item_judge_type_1_categories_item import (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType1CategoriesItem,
        )

        d = dict(src_dict)
        engine = cast(Literal["decision"], d.pop("engine"))
        if engine != "decision":
            raise ValueError(f"engine must match const 'decision', got '{engine}'")

        result_type = GetApiEvaluatorsTemplatesResponse200ItemJudgeType1ResultType(d.pop("resultType"))

        prompt = d.pop("prompt")

        _categories = d.pop("categories", UNSET)
        categories: list[GetApiEvaluatorsTemplatesResponse200ItemJudgeType1CategoriesItem] | Unset = UNSET
        if _categories is not UNSET:
            categories = []
            for categories_item_data in _categories:
                categories_item = GetApiEvaluatorsTemplatesResponse200ItemJudgeType1CategoriesItem.from_dict(
                    categories_item_data
                )

                categories.append(categories_item)

        fail_on = cast(list[str], d.pop("failOn", UNSET))

        reasons = cast(list[str], d.pop("reasons", UNSET))

        get_api_evaluators_templates_response_200_item_judge_type_1 = cls(
            engine=engine,
            result_type=result_type,
            prompt=prompt,
            categories=categories,
            fail_on=fail_on,
            reasons=reasons,
        )

        return get_api_evaluators_templates_response_200_item_judge_type_1
