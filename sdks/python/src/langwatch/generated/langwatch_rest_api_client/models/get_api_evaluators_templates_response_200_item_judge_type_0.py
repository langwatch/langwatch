from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_evaluators_templates_response_200_item_judge_type_0_result_type import (
    GetApiEvaluatorsTemplatesResponse200ItemJudgeType0ResultType,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_evaluators_templates_response_200_item_judge_type_0_categories_item import (
        GetApiEvaluatorsTemplatesResponse200ItemJudgeType0CategoriesItem,
    )


T = TypeVar("T", bound="GetApiEvaluatorsTemplatesResponse200ItemJudgeType0")


@_attrs_define
class GetApiEvaluatorsTemplatesResponse200ItemJudgeType0:
    """
    Attributes:
        engine (Literal['llm_judge']):
        result_type (GetApiEvaluatorsTemplatesResponse200ItemJudgeType0ResultType):
        prompt (str):
        categories (list[GetApiEvaluatorsTemplatesResponse200ItemJudgeType0CategoriesItem] | Unset):
        fail_on (list[str] | Unset):
    """

    engine: Literal["llm_judge"]
    result_type: GetApiEvaluatorsTemplatesResponse200ItemJudgeType0ResultType
    prompt: str
    categories: list[GetApiEvaluatorsTemplatesResponse200ItemJudgeType0CategoriesItem] | Unset = UNSET
    fail_on: list[str] | Unset = UNSET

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

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_evaluators_templates_response_200_item_judge_type_0_categories_item import (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType0CategoriesItem,
        )

        d = dict(src_dict)
        engine = cast(Literal["llm_judge"], d.pop("engine"))
        if engine != "llm_judge":
            raise ValueError(f"engine must match const 'llm_judge', got '{engine}'")

        result_type = GetApiEvaluatorsTemplatesResponse200ItemJudgeType0ResultType(d.pop("resultType"))

        prompt = d.pop("prompt")

        _categories = d.pop("categories", UNSET)
        categories: list[GetApiEvaluatorsTemplatesResponse200ItemJudgeType0CategoriesItem] | Unset = UNSET
        if _categories is not UNSET:
            categories = []
            for categories_item_data in _categories:
                categories_item = GetApiEvaluatorsTemplatesResponse200ItemJudgeType0CategoriesItem.from_dict(
                    categories_item_data
                )

                categories.append(categories_item)

        fail_on = cast(list[str], d.pop("failOn", UNSET))

        get_api_evaluators_templates_response_200_item_judge_type_0 = cls(
            engine=engine,
            result_type=result_type,
            prompt=prompt,
            categories=categories,
            fail_on=fail_on,
        )

        return get_api_evaluators_templates_response_200_item_judge_type_0
