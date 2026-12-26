from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.put_data_privacy_rule_response_200_config_pii_level import PutDataPrivacyRuleResponse200ConfigPiiLevel
from ..models.put_data_privacy_rule_response_200_config_pii_skip_categories_item import (
    PutDataPrivacyRuleResponse200ConfigPiiSkipCategoriesItem,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_data_privacy_rule_response_200_config_pii_read_around import (
        PutDataPrivacyRuleResponse200ConfigPiiReadAround,
    )


T = TypeVar("T", bound="PutDataPrivacyRuleResponse200ConfigPii")


@_attrs_define
class PutDataPrivacyRuleResponse200ConfigPii:
    """
    Attributes:
        level (PutDataPrivacyRuleResponse200ConfigPiiLevel):
        entities (list[str] | Unset):
        except_patterns (list[str] | Unset):
        fields (list[str] | Unset):
        skip_categories (list[PutDataPrivacyRuleResponse200ConfigPiiSkipCategoriesItem] | Unset):
        read_around (PutDataPrivacyRuleResponse200ConfigPiiReadAround | Unset):
    """

    level: PutDataPrivacyRuleResponse200ConfigPiiLevel
    entities: list[str] | Unset = UNSET
    except_patterns: list[str] | Unset = UNSET
    fields: list[str] | Unset = UNSET
    skip_categories: list[PutDataPrivacyRuleResponse200ConfigPiiSkipCategoriesItem] | Unset = UNSET
    read_around: PutDataPrivacyRuleResponse200ConfigPiiReadAround | Unset = UNSET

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
        from ..models.put_data_privacy_rule_response_200_config_pii_read_around import (
            PutDataPrivacyRuleResponse200ConfigPiiReadAround,
        )

        d = dict(src_dict)
        level = PutDataPrivacyRuleResponse200ConfigPiiLevel(d.pop("level"))

        entities = cast(list[str], d.pop("entities", UNSET))

        except_patterns = cast(list[str], d.pop("exceptPatterns", UNSET))

        fields = cast(list[str], d.pop("fields", UNSET))

        _skip_categories = d.pop("skipCategories", UNSET)
        skip_categories: list[PutDataPrivacyRuleResponse200ConfigPiiSkipCategoriesItem] | Unset = UNSET
        if _skip_categories is not UNSET:
            skip_categories = []
            for skip_categories_item_data in _skip_categories:
                skip_categories_item = PutDataPrivacyRuleResponse200ConfigPiiSkipCategoriesItem(
                    skip_categories_item_data
                )

                skip_categories.append(skip_categories_item)

        _read_around = d.pop("readAround", UNSET)
        read_around: PutDataPrivacyRuleResponse200ConfigPiiReadAround | Unset
        if isinstance(_read_around, Unset):
            read_around = UNSET
        else:
            read_around = PutDataPrivacyRuleResponse200ConfigPiiReadAround.from_dict(_read_around)

        put_data_privacy_rule_response_200_config_pii = cls(
            level=level,
            entities=entities,
            except_patterns=except_patterns,
            fields=fields,
            skip_categories=skip_categories,
            read_around=read_around,
        )

        return put_data_privacy_rule_response_200_config_pii
