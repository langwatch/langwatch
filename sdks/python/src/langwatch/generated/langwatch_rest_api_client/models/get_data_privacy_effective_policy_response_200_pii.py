from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_data_privacy_effective_policy_response_200_pii_level import (
    GetDataPrivacyEffectivePolicyResponse200PiiLevel,
)
from ..models.get_data_privacy_effective_policy_response_200_pii_skip_categories_item import (
    GetDataPrivacyEffectivePolicyResponse200PiiSkipCategoriesItem,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_data_privacy_effective_policy_response_200_pii_read_around import (
        GetDataPrivacyEffectivePolicyResponse200PiiReadAround,
    )


T = TypeVar("T", bound="GetDataPrivacyEffectivePolicyResponse200Pii")


@_attrs_define
class GetDataPrivacyEffectivePolicyResponse200Pii:
    """
    Attributes:
        level (GetDataPrivacyEffectivePolicyResponse200PiiLevel):
        entities (list[str]):
        except_patterns (list[str]):
        fields (list[str] | Unset):
        skip_categories (list[GetDataPrivacyEffectivePolicyResponse200PiiSkipCategoriesItem] | Unset):
        read_around (GetDataPrivacyEffectivePolicyResponse200PiiReadAround | Unset):
    """

    level: GetDataPrivacyEffectivePolicyResponse200PiiLevel
    entities: list[str]
    except_patterns: list[str]
    fields: list[str] | Unset = UNSET
    skip_categories: list[GetDataPrivacyEffectivePolicyResponse200PiiSkipCategoriesItem] | Unset = UNSET
    read_around: GetDataPrivacyEffectivePolicyResponse200PiiReadAround | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        level = self.level.value

        entities = self.entities

        except_patterns = self.except_patterns

        fields: list[str] | Unset = UNSET
        if not isinstance(self.fields, Unset):
            fields = self.fields

        skip_categories: list[str] | Unset = UNSET
        if not isinstance(self.skip_categories, Unset):
            skip_categories = []
            for skip_categories_item_data in self.skip_categories:
                skip_categories_item = skip_categories_item_data.value
                skip_categories.append(skip_categories_item)

        read_around: dict[str, Any] | Unset = UNSET
        if not isinstance(self.read_around, Unset):
            read_around = self.read_around.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "level": level,
                "entities": entities,
                "exceptPatterns": except_patterns,
            }
        )
        if fields is not UNSET:
            field_dict["fields"] = fields
        if skip_categories is not UNSET:
            field_dict["skipCategories"] = skip_categories
        if read_around is not UNSET:
            field_dict["readAround"] = read_around

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_data_privacy_effective_policy_response_200_pii_read_around import (
            GetDataPrivacyEffectivePolicyResponse200PiiReadAround,
        )

        d = dict(src_dict)
        level = GetDataPrivacyEffectivePolicyResponse200PiiLevel(d.pop("level"))

        entities = cast(list[str], d.pop("entities"))

        except_patterns = cast(list[str], d.pop("exceptPatterns"))

        fields = cast(list[str], d.pop("fields", UNSET))

        _skip_categories = d.pop("skipCategories", UNSET)
        skip_categories: list[GetDataPrivacyEffectivePolicyResponse200PiiSkipCategoriesItem] | Unset = UNSET
        if _skip_categories is not UNSET:
            skip_categories = []
            for skip_categories_item_data in _skip_categories:
                skip_categories_item = GetDataPrivacyEffectivePolicyResponse200PiiSkipCategoriesItem(
                    skip_categories_item_data
                )

                skip_categories.append(skip_categories_item)

        _read_around = d.pop("readAround", UNSET)
        read_around: GetDataPrivacyEffectivePolicyResponse200PiiReadAround | Unset
        if isinstance(_read_around, Unset):
            read_around = UNSET
        else:
            read_around = GetDataPrivacyEffectivePolicyResponse200PiiReadAround.from_dict(_read_around)

        get_data_privacy_effective_policy_response_200_pii = cls(
            level=level,
            entities=entities,
            except_patterns=except_patterns,
            fields=fields,
            skip_categories=skip_categories,
            read_around=read_around,
        )

        return get_data_privacy_effective_policy_response_200_pii
