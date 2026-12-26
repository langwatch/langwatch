from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_reasons_options_item import (
        PutApiEvaluatorsByIdBodyDecisionAsksType0ReasonsOptionsItem,
    )


T = TypeVar("T", bound="PutApiEvaluatorsByIdBodyDecisionAsksType0Reasons")


@_attrs_define
class PutApiEvaluatorsByIdBodyDecisionAsksType0Reasons:
    """
    Attributes:
        options (list[PutApiEvaluatorsByIdBodyDecisionAsksType0ReasonsOptionsItem]):
        ask_when (Literal['fail'] | Unset):  Default: 'fail'.
    """

    options: list[PutApiEvaluatorsByIdBodyDecisionAsksType0ReasonsOptionsItem]
    ask_when: Literal["fail"] | Unset = "fail"
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        options = []
        for options_item_data in self.options:
            options_item = options_item_data.to_dict()
            options.append(options_item)

        ask_when = self.ask_when

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "options": options,
            }
        )
        if ask_when is not UNSET:
            field_dict["askWhen"] = ask_when

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0_reasons_options_item import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0ReasonsOptionsItem,
        )

        d = dict(src_dict)
        options = []
        _options = d.pop("options")
        for options_item_data in _options:
            options_item = PutApiEvaluatorsByIdBodyDecisionAsksType0ReasonsOptionsItem.from_dict(options_item_data)

            options.append(options_item)

        ask_when = cast(Literal["fail"] | Unset, d.pop("askWhen", UNSET))
        if ask_when != "fail" and not isinstance(ask_when, Unset):
            raise ValueError(f"askWhen must match const 'fail', got '{ask_when}'")

        put_api_evaluators_by_id_body_decision_asks_type_0_reasons = cls(
            options=options,
            ask_when=ask_when,
        )

        put_api_evaluators_by_id_body_decision_asks_type_0_reasons.additional_properties = d
        return put_api_evaluators_by_id_body_decision_asks_type_0_reasons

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
