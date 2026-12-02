from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.redact_pii_response_200_entities_item import RedactPiiResponse200EntitiesItem
    from ..models.redact_pii_response_200_mapping import RedactPiiResponse200Mapping
    from ..models.redact_pii_response_200_messages_item import RedactPiiResponse200MessagesItem


T = TypeVar("T", bound="RedactPiiResponse200")


@_attrs_define
class RedactPiiResponse200:
    """
    Attributes:
        mapping (RedactPiiResponse200Mapping):
        mapping_id (str):
        entities (list[RedactPiiResponse200EntitiesItem]):
        texts (list[str] | Unset):
        messages (list[RedactPiiResponse200MessagesItem] | Unset):
    """

    mapping: RedactPiiResponse200Mapping
    mapping_id: str
    entities: list[RedactPiiResponse200EntitiesItem]
    texts: list[str] | Unset = UNSET
    messages: list[RedactPiiResponse200MessagesItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        mapping = self.mapping.to_dict()

        mapping_id = self.mapping_id

        entities = []
        for entities_item_data in self.entities:
            entities_item = entities_item_data.to_dict()
            entities.append(entities_item)

        texts: list[str] | Unset = UNSET
        if not isinstance(self.texts, Unset):
            texts = self.texts

        messages: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.messages, Unset):
            messages = []
            for messages_item_data in self.messages:
                messages_item = messages_item_data.to_dict()
                messages.append(messages_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "mapping": mapping,
                "mappingId": mapping_id,
                "entities": entities,
            }
        )
        if texts is not UNSET:
            field_dict["texts"] = texts
        if messages is not UNSET:
            field_dict["messages"] = messages

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.redact_pii_response_200_entities_item import RedactPiiResponse200EntitiesItem
        from ..models.redact_pii_response_200_mapping import RedactPiiResponse200Mapping
        from ..models.redact_pii_response_200_messages_item import RedactPiiResponse200MessagesItem

        d = dict(src_dict)
        mapping = RedactPiiResponse200Mapping.from_dict(d.pop("mapping"))

        mapping_id = d.pop("mappingId")

        entities = []
        _entities = d.pop("entities")
        for entities_item_data in _entities:
            entities_item = RedactPiiResponse200EntitiesItem.from_dict(entities_item_data)

            entities.append(entities_item)

        texts = cast(list[str], d.pop("texts", UNSET))

        _messages = d.pop("messages", UNSET)
        messages: list[RedactPiiResponse200MessagesItem] | Unset = UNSET
        if _messages is not UNSET:
            messages = []
            for messages_item_data in _messages:
                messages_item = RedactPiiResponse200MessagesItem.from_dict(messages_item_data)

                messages.append(messages_item)

        redact_pii_response_200 = cls(
            mapping=mapping,
            mapping_id=mapping_id,
            entities=entities,
            texts=texts,
            messages=messages,
        )

        return redact_pii_response_200
