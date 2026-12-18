from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_dataset_body_column_types_item import PostApiDatasetBodyColumnTypesItem
    from ..models.post_api_dataset_body_entries_item import PostApiDatasetBodyEntriesItem


T = TypeVar("T", bound="PostApiDatasetBody")


@_attrs_define
class PostApiDatasetBody:
    """
    Attributes:
        name (str):
        column_types (list[PostApiDatasetBodyColumnTypesItem] | Unset):
        entries (list[PostApiDatasetBodyEntriesItem] | Unset): The dataset's first rows, written with it in one call.
            Each key must be a column in `columnTypes`.
    """

    name: str
    column_types: list[PostApiDatasetBodyColumnTypesItem] | Unset = UNSET
    entries: list[PostApiDatasetBodyEntriesItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        name = self.name

        column_types: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.column_types, Unset):
            column_types = []
            for column_types_item_data in self.column_types:
                column_types_item = column_types_item_data.to_dict()
                column_types.append(column_types_item)

        entries: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.entries, Unset):
            entries = []
            for entries_item_data in self.entries:
                entries_item = entries_item_data.to_dict()
                entries.append(entries_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "name": name,
            }
        )
        if column_types is not UNSET:
            field_dict["columnTypes"] = column_types
        if entries is not UNSET:
            field_dict["entries"] = entries

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_dataset_body_column_types_item import PostApiDatasetBodyColumnTypesItem
        from ..models.post_api_dataset_body_entries_item import PostApiDatasetBodyEntriesItem

        d = dict(src_dict)
        name = d.pop("name")

        _column_types = d.pop("columnTypes", UNSET)
        column_types: list[PostApiDatasetBodyColumnTypesItem] | Unset = UNSET
        if _column_types is not UNSET:
            column_types = []
            for column_types_item_data in _column_types:
                column_types_item = PostApiDatasetBodyColumnTypesItem.from_dict(column_types_item_data)

                column_types.append(column_types_item)

        _entries = d.pop("entries", UNSET)
        entries: list[PostApiDatasetBodyEntriesItem] | Unset = UNSET
        if _entries is not UNSET:
            entries = []
            for entries_item_data in _entries:
                entries_item = PostApiDatasetBodyEntriesItem.from_dict(entries_item_data)

                entries.append(entries_item)

        post_api_dataset_body = cls(
            name=name,
            column_types=column_types,
            entries=entries,
        )

        return post_api_dataset_body
