from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_mode import (
    GetDataPrivacyEffectivePolicyResponse200PiiReadAroundMode,
)

if TYPE_CHECKING:
    from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_0 import (
        GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0,
    )
    from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_1 import (
        GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1,
    )
    from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_2 import (
        GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType2,
    )


T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200PiiReadAround")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200PiiReadAround:
    """
    Attributes:
        mode (GetDataPrivacyEffectivePolicyResponse200PiiReadAroundMode):
        patterns (list[GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0 |
            GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1 |
            GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType2]):
    """

    mode: GetDataPrivacyEffectivePolicyResponse200PiiReadAroundMode
    patterns: list[
        GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0
        | GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1
        | GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType2
    ]

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_0 import (
            GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0,
        )
        from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_1 import (
            GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1,
        )

        mode = self.mode.value

        patterns = []
        for patterns_item_data in self.patterns:
            patterns_item: dict[str, Any]
            if isinstance(patterns_item_data, GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0):
                patterns_item = patterns_item_data.to_dict()
            elif isinstance(patterns_item_data, GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1):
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
        from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_0 import (
            GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0,
        )
        from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_1 import (
            GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1,
        )
        from ..models.get_data_privacy_effective_policy_response_200_pii_read_around_patterns_item_type_2 import (
            GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType2,
        )

        d = dict(src_dict)
        mode = GetDataPrivacyEffectivePolicyResponse200PiiReadAroundMode(d.pop("mode"))

        patterns = []
        _patterns = d.pop("patterns")
        for patterns_item_data in _patterns:

            def _parse_patterns_item(
                data: object,
            ) -> (
                GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0
                | GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1
                | GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType2
            ):
                try:
                    if not isinstance(data, dict):
                        raise TypeError()
                    patterns_item_type_0 = (
                        GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType0.from_dict(data)
                    )

                    return patterns_item_type_0
                except (TypeError, ValueError, AttributeError, KeyError):
                    pass
                try:
                    if not isinstance(data, dict):
                        raise TypeError()
                    patterns_item_type_1 = (
                        GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType1.from_dict(data)
                    )

                    return patterns_item_type_1
                except (TypeError, ValueError, AttributeError, KeyError):
                    pass
                if not isinstance(data, dict):
                    raise TypeError()
                patterns_item_type_2 = GetDataPrivacyEffectivePolicyResponse200PiiReadAroundPatternsItemType2.from_dict(
                    data
                )

                return patterns_item_type_2

            patterns_item = _parse_patterns_item(patterns_item_data)

            patterns.append(patterns_item)

        get_data_privacy_effective_policy_response_200_pii_read_around = cls(
            mode=mode,
            patterns=patterns,
        )

        return get_data_privacy_effective_policy_response_200_pii_read_around
