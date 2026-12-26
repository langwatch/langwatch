from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_level import (
    ListDataPrivacyRulesResponse200RulesItemConfigPiiLevel,
)
from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_skip_categories_item import (
    ListDataPrivacyRulesResponse200RulesItemConfigPiiSkipCategoriesItem,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around import (
        ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAround,
    )


T = TypeVar("T", bound="ListDataPrivacyRulesResponse200RulesItemConfigPii")


@_attrs_define
class ListDataPrivacyRulesResponse200RulesItemConfigPii:
    """
    Attributes:
        level (ListDataPrivacyRulesResponse200RulesItemConfigPiiLevel):
        entities (list[str] | Unset):
        except_patterns (list[str] | Unset):
        fields (list[str] | Unset):
        skip_categories (list[ListDataPrivacyRulesResponse200RulesItemConfigPiiSkipCategoriesItem] | Unset):
        read_around (ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAround | Unset):
    """

    level: ListDataPrivacyRulesResponse200RulesItemConfigPiiLevel
    entities: list[str] | Unset = UNSET
    except_patterns: list[str] | Unset = UNSET
    fields: list[str] | Unset = UNSET
    skip_categories: list[ListDataPrivacyRulesResponse200RulesItemConfigPiiSkipCategoriesItem] | Unset = UNSET
    read_around: ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAround | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        level = self.level.value

        entities: list[str] | Unset = UNSET
        if not isinstance(self.entities, Unset):
            entities = self.entities

        except_patterns: list[str] | Unset = UNSET
        if not isinstance(self.except_patterns, Unset):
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
            }
        )
        if entities is not UNSET:
            field_dict["entities"] = entities
        if except_patterns is not UNSET:
            field_dict["exceptPatterns"] = except_patterns
        if fields is not UNSET:
            field_dict["fields"] = fields
        if skip_categories is not UNSET:
            field_dict["skipCategories"] = skip_categories
        if read_around is not UNSET:
            field_dict["readAround"] = read_around

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.list_data_privacy_rules_response_200_rules_item_config_pii_read_around import (
            ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAround,
        )

        d = dict(src_dict)
        level = ListDataPrivacyRulesResponse200RulesItemConfigPiiLevel(d.pop("level"))

        entities = cast(list[str], d.pop("entities", UNSET))

        except_patterns = cast(list[str], d.pop("exceptPatterns", UNSET))

        fields = cast(list[str], d.pop("fields", UNSET))

        _skip_categories = d.pop("skipCategories", UNSET)
        skip_categories: list[ListDataPrivacyRulesResponse200RulesItemConfigPiiSkipCategoriesItem] | Unset = UNSET
        if _skip_categories is not UNSET:
            skip_categories = []
            for skip_categories_item_data in _skip_categories:
                skip_categories_item = ListDataPrivacyRulesResponse200RulesItemConfigPiiSkipCategoriesItem(
                    skip_categories_item_data
                )

                skip_categories.append(skip_categories_item)

        _read_around = d.pop("readAround", UNSET)
        read_around: ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAround | Unset
        if isinstance(_read_around, Unset):
            read_around = UNSET
        else:
            read_around = ListDataPrivacyRulesResponse200RulesItemConfigPiiReadAround.from_dict(_read_around)

        list_data_privacy_rules_response_200_rules_item_config_pii = cls(
            level=level,
            entities=entities,
            except_patterns=except_patterns,
            fields=fields,
            skip_categories=skip_categories,
            read_around=read_around,
        )

        return list_data_privacy_rules_response_200_rules_item_config_pii
