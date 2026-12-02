from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.redact_pii_body_level import RedactPiiBodyLevel
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.redact_pii_body_mapping import RedactPiiBodyMapping
    from ..models.redact_pii_body_messages_item import RedactPiiBodyMessagesItem


T = TypeVar("T", bound="RedactPiiBody")


@_attrs_define
class RedactPiiBody:
    """
    Attributes:
        texts (list[str] | Unset):
        messages (list[RedactPiiBodyMessagesItem] | Unset):
        level (RedactPiiBodyLevel | Unset):  Default: RedactPiiBodyLevel.STRICT.
        mapping (RedactPiiBodyMapping | Unset):
        mapping_id (str | Unset):
    """

    texts: list[str] | Unset = UNSET
    messages: list[RedactPiiBodyMessagesItem] | Unset = UNSET
    level: RedactPiiBodyLevel | Unset = RedactPiiBodyLevel.STRICT
    mapping: RedactPiiBodyMapping | Unset = UNSET
    mapping_id: str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        texts: list[str] | Unset = UNSET
        if not isinstance(self.texts, Unset):
            texts = self.texts

        messages: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.messages, Unset):
            messages = []
            for messages_item_data in self.messages:
                messages_item = messages_item_data.to_dict()
                messages.append(messages_item)

        level: str | Unset = UNSET
        if not isinstance(self.level, Unset):
            level = self.level.value

        mapping: dict[str, Any] | Unset = UNSET
        if not isinstance(self.mapping, Unset):
            mapping = self.mapping.to_dict()

        mapping_id = self.mapping_id

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update({})
        if texts is not UNSET:
            field_dict["texts"] = texts
        if messages is not UNSET:
            field_dict["messages"] = messages
        if level is not UNSET:
            field_dict["level"] = level
        if mapping is not UNSET:
            field_dict["mapping"] = mapping
        if mapping_id is not UNSET:
            field_dict["mappingId"] = mapping_id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.redact_pii_body_mapping import RedactPiiBodyMapping
        from ..models.redact_pii_body_messages_item import RedactPiiBodyMessagesItem

        d = dict(src_dict)
        texts = cast(list[str], d.pop("texts", UNSET))

        _messages = d.pop("messages", UNSET)
        messages: list[RedactPiiBodyMessagesItem] | Unset = UNSET
        if _messages is not UNSET:
            messages = []
            for messages_item_data in _messages:
                messages_item = RedactPiiBodyMessagesItem.from_dict(messages_item_data)

                messages.append(messages_item)

        _level = d.pop("level", UNSET)
        level: RedactPiiBodyLevel | Unset
        if isinstance(_level, Unset):
            level = UNSET
        else:
            level = RedactPiiBodyLevel(_level)

        _mapping = d.pop("mapping", UNSET)
        mapping: RedactPiiBodyMapping | Unset
        if isinstance(_mapping, Unset):
            mapping = UNSET
        else:
            mapping = RedactPiiBodyMapping.from_dict(_mapping)

        mapping_id = d.pop("mappingId", UNSET)

        redact_pii_body = cls(
            texts=texts,
            messages=messages,
            level=level,
            mapping=mapping,
            mapping_id=mapping_id,
        )

        redact_pii_body.additional_properties = d
        return redact_pii_body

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
