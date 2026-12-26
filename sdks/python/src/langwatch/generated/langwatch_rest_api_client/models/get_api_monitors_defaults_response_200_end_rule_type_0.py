from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EndRuleType0")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EndRuleType0:
    """
    Attributes:
        on_ended_attribute (bool):
        also_ends_when (None | str):
        quiet_minutes (int | None):
    """

    on_ended_attribute: bool
    also_ends_when: None | str
    quiet_minutes: int | None

    def to_dict(self) -> dict[str, Any]:
        on_ended_attribute = self.on_ended_attribute

        also_ends_when: None | str
        also_ends_when = self.also_ends_when

        quiet_minutes: int | None
        quiet_minutes = self.quiet_minutes

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "onEndedAttribute": on_ended_attribute,
                "alsoEndsWhen": also_ends_when,
                "quietMinutes": quiet_minutes,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        on_ended_attribute = d.pop("onEndedAttribute")

        def _parse_also_ends_when(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        also_ends_when = _parse_also_ends_when(d.pop("alsoEndsWhen"))

        def _parse_quiet_minutes(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        quiet_minutes = _parse_quiet_minutes(d.pop("quietMinutes"))

        get_api_monitors_defaults_response_200_end_rule_type_0 = cls(
            on_ended_attribute=on_ended_attribute,
            also_ends_when=also_ends_when,
            quiet_minutes=quiet_minutes,
        )

        return get_api_monitors_defaults_response_200_end_rule_type_0
