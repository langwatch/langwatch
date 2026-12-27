from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.span_input_output_type_3_value_cost_type_0 import SpanInputOutputType3ValueCostType0


T = TypeVar("T", bound="SpanInputOutputType3Value")


@_attrs_define
class SpanInputOutputType3Value:
    """
    Attributes:
        status (Literal['error'] | Literal['processed'] | Literal['skipped']):
        passed (bool | None | Unset):
        score (float | None | Unset):
        label (None | str | Unset):
        details (None | str | Unset):
        cost (None | SpanInputOutputType3ValueCostType0 | Unset):
    """

    status: Literal["error"] | Literal["processed"] | Literal["skipped"]
    passed: bool | None | Unset = UNSET
    score: float | None | Unset = UNSET
    label: None | str | Unset = UNSET
    details: None | str | Unset = UNSET
    cost: None | SpanInputOutputType3ValueCostType0 | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.span_input_output_type_3_value_cost_type_0 import SpanInputOutputType3ValueCostType0

        status: Literal["error"] | Literal["processed"] | Literal["skipped"]
        status = self.status

        passed: bool | None | Unset
        if isinstance(self.passed, Unset):
            passed = UNSET
        else:
            passed = self.passed

        score: float | None | Unset
        if isinstance(self.score, Unset):
            score = UNSET
        else:
            score = self.score

        label: None | str | Unset
        if isinstance(self.label, Unset):
            label = UNSET
        else:
            label = self.label

        details: None | str | Unset
        if isinstance(self.details, Unset):
            details = UNSET
        else:
            details = self.details

        cost: dict[str, Any] | None | Unset
        if isinstance(self.cost, Unset):
            cost = UNSET
        elif isinstance(self.cost, SpanInputOutputType3ValueCostType0):
            cost = self.cost.to_dict()
        else:
            cost = self.cost

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "status": status,
            }
        )
        if passed is not UNSET:
            field_dict["passed"] = passed
        if score is not UNSET:
            field_dict["score"] = score
        if label is not UNSET:
            field_dict["label"] = label
        if details is not UNSET:
            field_dict["details"] = details
        if cost is not UNSET:
            field_dict["cost"] = cost

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.span_input_output_type_3_value_cost_type_0 import SpanInputOutputType3ValueCostType0

        d = dict(src_dict)

        def _parse_status(data: object) -> Literal["error"] | Literal["processed"] | Literal["skipped"]:
            if data in (
                "processed",
                "skipped",
                "error",
            ):
                return cast(Literal["error"] | Literal["processed"] | Literal["skipped"], data)
            raise ValueError(f"status must be one of 'processed', 'skipped', 'error', got '{data}'")

        status = _parse_status(d.pop("status"))

        def _parse_passed(data: object) -> bool | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(bool | None | Unset, data)

        passed = _parse_passed(d.pop("passed", UNSET))

        def _parse_score(data: object) -> float | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(float | None | Unset, data)

        score = _parse_score(d.pop("score", UNSET))

        def _parse_label(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        label = _parse_label(d.pop("label", UNSET))

        def _parse_details(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        details = _parse_details(d.pop("details", UNSET))

        def _parse_cost(data: object) -> None | SpanInputOutputType3ValueCostType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                cost_type_0 = SpanInputOutputType3ValueCostType0.from_dict(data)

                return cost_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | SpanInputOutputType3ValueCostType0 | Unset, data)

        cost = _parse_cost(d.pop("cost", UNSET))

        span_input_output_type_3_value = cls(
            status=status,
            passed=passed,
            score=score,
            label=label,
            details=details,
            cost=cost,
        )

        span_input_output_type_3_value.additional_properties = d
        return span_input_output_type_3_value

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
