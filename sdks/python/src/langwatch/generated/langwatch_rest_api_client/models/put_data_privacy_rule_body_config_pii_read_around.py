from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_body_config_pii_read_around_mode import (
    PutDataPrivacyRuleBodyConfigPiiReadAroundMode,
)

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_0 import (
        PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0,
    )
    from ..models.put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_1 import (
        PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType1,
    )
    from ..models.put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_2 import (
        PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType2,
    )


T = TypeVar("T", bound="PutDataPrivacyRuleBodyConfigPiiReadAround")


@_attrs_define
class PutDataPrivacyRuleBodyConfigPiiReadAround:
    """
    Attributes:
        mode (PutDataPrivacyRuleBodyConfigPiiReadAroundMode):
        patterns (list[PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0 |
            PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType1 |
            PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType2]):
    """

    mode: PutDataPrivacyRuleBodyConfigPiiReadAroundMode
    patterns: list[
        PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0
        | PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType1
        | PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType2
    ]

    def to_dict(self) -> dict[str, Any]:
        from ..models.put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_0 import (
            PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0,
        )
        from ..models.put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_1 import (
            PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType1,
        )

        mode = self.mode.value

        patterns = []
        for patterns_item_data in self.patterns:
            patterns_item: dict[str, Any]
            if isinstance(patterns_item_data, PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0):
                patterns_item = patterns_item_data.to_dict()
            elif isinstance(patterns_item_data, PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType1):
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
        from ..models.put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_0 import (
            PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0,
        )
        from ..models.put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_1 import (
            PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType1,
        )
        from ..models.put_data_privacy_rule_body_config_pii_read_around_patterns_item_type_2 import (
            PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType2,
        )

        d = dict(src_dict)
        mode = PutDataPrivacyRuleBodyConfigPiiReadAroundMode(d.pop("mode"))

        patterns = []
        _patterns = d.pop("patterns")
        for patterns_item_data in _patterns:

            def _parse_patterns_item(
                data: object,
            ) -> (
                PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0
                | PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType1
                | PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType2
            ):
                try:
                    if not isinstance(data, dict):
                        raise TypeError()
                    patterns_item_type_0 = PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType0.from_dict(data)

                    return patterns_item_type_0
                except (TypeError, ValueError, AttributeError, KeyError):
                    pass
                try:
                    if not isinstance(data, dict):
                        raise TypeError()
                    patterns_item_type_1 = PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType1.from_dict(data)

                    return patterns_item_type_1
                except (TypeError, ValueError, AttributeError, KeyError):
                    pass
                if not isinstance(data, dict):
                    raise TypeError()
                patterns_item_type_2 = PutDataPrivacyRuleBodyConfigPiiReadAroundPatternsItemType2.from_dict(data)

                return patterns_item_type_2

            patterns_item = _parse_patterns_item(patterns_item_data)

            patterns.append(patterns_item)

        put_data_privacy_rule_body_config_pii_read_around = cls(
            mode=mode,
            patterns=patterns,
        )

        return put_data_privacy_rule_body_config_pii_read_around
