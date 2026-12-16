from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type4")


@_attrs_define
class PatchApiGatewayV1VirtualKeysByIdBodyProviderCredentialType0Type4:
    """
    Attributes:
        kind (Literal['azure-openai']):
        api_key (str):
        endpoint (str):
        api_version (str):
        api_gateway_base_url (str | Unset):
        models (list[str] | Unset): Models this credential serves. They become the key's allowed models when its config
            names none.
    """

    kind: Literal["azure-openai"]
    api_key: str
    endpoint: str
    api_version: str
    api_gateway_base_url: str | Unset = UNSET
    models: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind

        api_key = self.api_key

        endpoint = self.endpoint

        api_version = self.api_version

        api_gateway_base_url = self.api_gateway_base_url

        models: list[str] | Unset = UNSET
        if not isinstance(self.models, Unset):
            models = self.models

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "api_key": api_key,
                "endpoint": endpoint,
                "api_version": api_version,
            }
        )
        if api_gateway_base_url is not UNSET:
            field_dict["api_gateway_base_url"] = api_gateway_base_url
        if models is not UNSET:
            field_dict["models"] = models

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = cast(Literal["azure-openai"], d.pop("kind"))
        if kind != "azure-openai":
            raise ValueError(f"kind must match const 'azure-openai', got '{kind}'")

        api_key = d.pop("api_key")

        endpoint = d.pop("endpoint")

        api_version = d.pop("api_version")

        api_gateway_base_url = d.pop("api_gateway_base_url", UNSET)

        models = cast(list[str], d.pop("models", UNSET))

        patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_4 = cls(
            kind=kind,
            api_key=api_key,
            endpoint=endpoint,
            api_version=api_version,
            api_gateway_base_url=api_gateway_base_url,
            models=models,
        )

        return patch_api_gateway_v1_virtual_keys_by_id_body_provider_credential_type_0_type_4
