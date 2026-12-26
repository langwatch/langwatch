from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_reasons_options_item import (
        GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0ReasonsOptionsItem,
    )


T = TypeVar("T", bound="GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0Reasons")


@_attrs_define
class GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0Reasons:
    """
    Attributes:
        options (list[GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0ReasonsOptionsItem]):
        ask_when (Literal['fail']):  Default: 'fail'.
    """

    options: list[GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0ReasonsOptionsItem]
    ask_when: Literal["fail"] = "fail"

    def to_dict(self) -> dict[str, Any]:
        options = []
        for options_item_data in self.options:
            options_item = options_item_data.to_dict()
            options.append(options_item)

        ask_when = self.ask_when

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "options": options,
                "askWhen": ask_when,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_reasons_options_item import (
            GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0ReasonsOptionsItem,
        )

        d = dict(src_dict)
        options = []
        _options = d.pop("options")
        for options_item_data in _options:
            options_item = GetApiEvaluatorsByIdOrSlugResponse200DecisionAsksType0ReasonsOptionsItem.from_dict(
                options_item_data
            )

            options.append(options_item)

        ask_when = cast(Literal["fail"], d.pop("askWhen"))
        if ask_when != "fail":
            raise ValueError(f"askWhen must match const 'fail', got '{ask_when}'")

        get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_reasons = cls(
            options=options,
            ask_when=ask_when,
        )

        return get_api_evaluators_by_id_or_slug_response_200_decision_asks_type_0_reasons
