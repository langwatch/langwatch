from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiEvaluatorsTemplatesResponse200ItemJudgeType2")


@_attrs_define
class GetApiEvaluatorsTemplatesResponse200ItemJudgeType2:
    """
    Attributes:
        engine (Literal['code']):
        code (str):
    """

    engine: Literal["code"]
    code: str

    def to_dict(self) -> dict[str, Any]:
        engine = self.engine

        code = self.code

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "engine": engine,
                "code": code,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        engine = cast(Literal["code"], d.pop("engine"))
        if engine != "code":
            raise ValueError(f"engine must match const 'code', got '{engine}'")

        code = d.pop("code")

        get_api_evaluators_templates_response_200_item_judge_type_2 = cls(
            engine=engine,
            code=code,
        )

        return get_api_evaluators_templates_response_200_item_judge_type_2
