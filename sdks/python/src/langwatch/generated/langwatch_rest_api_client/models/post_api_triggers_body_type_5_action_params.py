from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiTriggersBodyType5ActionParams")


@_attrs_define
class PostApiTriggersBodyType5ActionParams:
    """Label matched traces.

    Attributes:
        label (str): The label added to matched traces, filterable as label:<name> in the traces view.
        remove_on_pass (bool | Unset): On an evaluations query: whether a later passing result of the same evaluation
            takes the label off again. Defaults to true. A pass the query itself matches, such as one on `WHERE EvaluatorId
            = 'monitor_1' AND Passed = 1`, keeps the label. When true, the query names exactly one evaluation with
            `EvaluatorId = '<id>'` and every condition is on the result's own columns; otherwise the save is refused with
            automation_label_query_required (reason no_evaluator or unchecked_condition). A monitorId does not stand in for
            that predicate: with a monitorId and no `EvaluatorId = '<that id>'` in the query, the save is refused with
            trigger_monitor_mismatch first.
    """

    label: str
    remove_on_pass: bool | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        label = self.label

        remove_on_pass = self.remove_on_pass

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "label": label,
            }
        )
        if remove_on_pass is not UNSET:
            field_dict["removeOnPass"] = remove_on_pass

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        label = d.pop("label")

        remove_on_pass = d.pop("removeOnPass", UNSET)

        post_api_triggers_body_type_5_action_params = cls(
            label=label,
            remove_on_pass=remove_on_pass,
        )

        post_api_triggers_body_type_5_action_params.additional_properties = d
        return post_api_triggers_body_type_5_action_params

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
