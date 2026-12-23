from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_mode import (
    ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundMode,
)

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_0 import (
        ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0,
    )
    from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_1 import (
        ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType1,
    )
    from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_2 import (
        ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType2,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAround")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAround:
    """
    Attributes:
        mode (ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundMode):
        patterns (list[ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0 |
            ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType1 |
            ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType2]):
    """

    mode: ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundMode
    patterns: list[
        ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0
        | ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType1
        | ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType2
    ]

    def to_dict(self) -> dict[str, Any]:
        from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_0 import (
            ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0,
        )
        from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_1 import (
            ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType1,
        )

        mode = self.mode.value

        patterns = []
        for patterns_item_data in self.patterns:
            patterns_item: dict[str, Any]
            if isinstance(
                patterns_item_data, ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0
            ):
                patterns_item = patterns_item_data.to_dict()
            elif isinstance(
                patterns_item_data, ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType1
            ):
                patterns_item = patterns_item_data.to_dict()
            else:
                patterns_item = patterns_item_data.to_dict()

            patterns.append(patterns_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "mode": mode,
                "patterns": patterns,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_0 import (
            ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0,
        )
        from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_1 import (
            ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType1,
        )
        from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around_patterns_item_type_2 import (
            ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType2,
        )

        d = dict(src_dict)
        mode = ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundMode(d.pop("mode"))

        patterns = []
        _patterns = d.pop("patterns")
        for patterns_item_data in _patterns:

            def _parse_patterns_item(
                data: object,
            ) -> (
                ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0
                | ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType1
                | ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType2
            ):
                try:
                    if not isinstance(data, dict):
                        raise TypeError()
                    patterns_item_type_0 = (
                        ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType0.from_dict(data)
                    )

                    return patterns_item_type_0
                except (TypeError, ValueError, AttributeError, KeyError):
                    pass
                try:
                    if not isinstance(data, dict):
                        raise TypeError()
                    patterns_item_type_1 = (
                        ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType1.from_dict(data)
                    )

                    return patterns_item_type_1
                except (TypeError, ValueError, AttributeError, KeyError):
                    pass
                if not isinstance(data, dict):
                    raise TypeError()
                patterns_item_type_2 = (
                    ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAroundPatternsItemType2.from_dict(data)
                )

                return patterns_item_type_2

            patterns_item = _parse_patterns_item(patterns_item_data)

            patterns.append(patterns_item)

        list_data_privacy_rules_response_200_rules_item_config_pii_read_around = cls(
            mode=mode,
            patterns=patterns,
        )

        return list_data_privacy_rules_response_200_rules_item_config_pii_read_around
