from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_evaluators_templates_response_200_item_judge_type_3_result_type import (
    GetApiEvaluatorsTemplatesResponse200ItemJudgeType3ResultType,
)

T = TypeVar("T", bound="GetApiEvaluatorsTemplatesResponse200ItemJudgeType3")


@_attrs_define
class GetApiEvaluatorsTemplatesResponse200ItemJudgeType3:
    """
    Attributes:
        engine (Literal['query']):
        result_type (GetApiEvaluatorsTemplatesResponse200ItemJudgeType3ResultType):
        column (str):
        fail_on_match (bool):
    """

    engine: Literal["query"]
    result_type: GetApiEvaluatorsTemplatesResponse200ItemJudgeType3ResultType
    column: str
    fail_on_match: bool

    def to_dict(self) -> dict[str, Any]:
        engine = self.engine

        result_type = self.result_type.value

        column = self.column

        fail_on_match = self.fail_on_match

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "engine": engine,
                "resultType": result_type,
                "column": column,
                "failOnMatch": fail_on_match,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        engine = cast(Literal["query"], d.pop("engine"))
        if engine != "query":
            raise ValueError(f"engine must match const 'query', got '{engine}'")

        result_type = GetApiEvaluatorsTemplatesResponse200ItemJudgeType3ResultType(d.pop("resultType"))

        column = d.pop("column")

        fail_on_match = d.pop("failOnMatch")

        get_api_evaluators_templates_response_200_item_judge_type_3 = cls(
            engine=engine,
            result_type=result_type,
            column=column,
            fail_on_match=fail_on_match,
        )

        return get_api_evaluators_templates_response_200_item_judge_type_3
