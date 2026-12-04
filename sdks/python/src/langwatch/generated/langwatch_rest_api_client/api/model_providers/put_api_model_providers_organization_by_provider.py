from typing import Any
from urllib.parse import quote

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.put_api_model_providers_organization_by_provider_body import (
    PutApiModelProvidersOrganizationByProviderBody,
)
from ...models.put_api_model_providers_organization_by_provider_response_200 import (
    PutApiModelProvidersOrganizationByProviderResponse200,
)
from ...models.put_api_model_providers_organization_by_provider_response_400 import (
    PutApiModelProvidersOrganizationByProviderResponse400,
)
from ...models.put_api_model_providers_organization_by_provider_response_401 import (
    PutApiModelProvidersOrganizationByProviderResponse401,
)
from ...models.put_api_model_providers_organization_by_provider_response_409 import (
    PutApiModelProvidersOrganizationByProviderResponse409,
)
from ...models.put_api_model_providers_organization_by_provider_response_422 import (
    PutApiModelProvidersOrganizationByProviderResponse422,
)
from ...models.put_api_model_providers_organization_by_provider_response_500 import (
    PutApiModelProvidersOrganizationByProviderResponse500,
)
from ...types import Response, safe_http_status


def _get_kwargs(
    provider: str,
    *,
    body: PutApiModelProvidersOrganizationByProviderBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "put",
        "url": "/api/v1/model-providers/organization/{provider}".format(
            provider=quote(str(provider), safe=""),
        ),
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    PutApiModelProvidersOrganizationByProviderResponse200
    | PutApiModelProvidersOrganizationByProviderResponse400
    | PutApiModelProvidersOrganizationByProviderResponse401
    | PutApiModelProvidersOrganizationByProviderResponse409
    | PutApiModelProvidersOrganizationByProviderResponse422
    | PutApiModelProvidersOrganizationByProviderResponse500
    | None
):
    if response.status_code == 200:
        response_200 = PutApiModelProvidersOrganizationByProviderResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 400:
        response_400 = PutApiModelProvidersOrganizationByProviderResponse400.from_dict(response.json())

        return response_400

    if response.status_code == 401:
        response_401 = PutApiModelProvidersOrganizationByProviderResponse401.from_dict(response.json())

        return response_401

    if response.status_code == 409:
        response_409 = PutApiModelProvidersOrganizationByProviderResponse409.from_dict(response.json())

        return response_409

    if response.status_code == 422:
        response_422 = PutApiModelProvidersOrganizationByProviderResponse422.from_dict(response.json())

        return response_422

    if response.status_code == 500:
        response_500 = PutApiModelProvidersOrganizationByProviderResponse500.from_dict(response.json())

        return response_500

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    PutApiModelProvidersOrganizationByProviderResponse200
    | PutApiModelProvidersOrganizationByProviderResponse400
    | PutApiModelProvidersOrganizationByProviderResponse401
    | PutApiModelProvidersOrganizationByProviderResponse409
    | PutApiModelProvidersOrganizationByProviderResponse422
    | PutApiModelProvidersOrganizationByProviderResponse500
]:
    # LangWatch override: use safe_http_status to tolerate non-IANA status codes
    # (Cloudflare 520-527, AWS WAF 561, etc). Upstream still crashes here.
    # Tracked upstream: https://github.com/openapi-generators/openapi-python-client/pull/1407
    return Response(
        status_code=safe_http_status(response.status_code),
        content=response.content,
        headers=response.headers,
        parsed=_parse_response(client=client, response=response),
    )


def sync_detailed(
    provider: str,
    *,
    client: AuthenticatedClient,
    body: PutApiModelProvidersOrganizationByProviderBody,
) -> Response[
    PutApiModelProvidersOrganizationByProviderResponse200
    | PutApiModelProvidersOrganizationByProviderResponse400
    | PutApiModelProvidersOrganizationByProviderResponse401
    | PutApiModelProvidersOrganizationByProviderResponse409
    | PutApiModelProvidersOrganizationByProviderResponse422
    | PutApiModelProvidersOrganizationByProviderResponse500
]:
    """Create or update an organization-level model provider. Secret fields left out, or sent masked, keep
    their stored value. Requires organization:manage at the organization.

    Args:
        provider (str):
        body (PutApiModelProvidersOrganizationByProviderBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PutApiModelProvidersOrganizationByProviderResponse200 | PutApiModelProvidersOrganizationByProviderResponse400 | PutApiModelProvidersOrganizationByProviderResponse401 | PutApiModelProvidersOrganizationByProviderResponse409 | PutApiModelProvidersOrganizationByProviderResponse422 | PutApiModelProvidersOrganizationByProviderResponse500]
    """

    kwargs = _get_kwargs(
        provider=provider,
        body=body,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    provider: str,
    *,
    client: AuthenticatedClient,
    body: PutApiModelProvidersOrganizationByProviderBody,
) -> (
    PutApiModelProvidersOrganizationByProviderResponse200
    | PutApiModelProvidersOrganizationByProviderResponse400
    | PutApiModelProvidersOrganizationByProviderResponse401
    | PutApiModelProvidersOrganizationByProviderResponse409
    | PutApiModelProvidersOrganizationByProviderResponse422
    | PutApiModelProvidersOrganizationByProviderResponse500
    | None
):
    """Create or update an organization-level model provider. Secret fields left out, or sent masked, keep
    their stored value. Requires organization:manage at the organization.

    Args:
        provider (str):
        body (PutApiModelProvidersOrganizationByProviderBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PutApiModelProvidersOrganizationByProviderResponse200 | PutApiModelProvidersOrganizationByProviderResponse400 | PutApiModelProvidersOrganizationByProviderResponse401 | PutApiModelProvidersOrganizationByProviderResponse409 | PutApiModelProvidersOrganizationByProviderResponse422 | PutApiModelProvidersOrganizationByProviderResponse500
    """

    return sync_detailed(
        provider=provider,
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    provider: str,
    *,
    client: AuthenticatedClient,
    body: PutApiModelProvidersOrganizationByProviderBody,
) -> Response[
    PutApiModelProvidersOrganizationByProviderResponse200
    | PutApiModelProvidersOrganizationByProviderResponse400
    | PutApiModelProvidersOrganizationByProviderResponse401
    | PutApiModelProvidersOrganizationByProviderResponse409
    | PutApiModelProvidersOrganizationByProviderResponse422
    | PutApiModelProvidersOrganizationByProviderResponse500
]:
    """Create or update an organization-level model provider. Secret fields left out, or sent masked, keep
    their stored value. Requires organization:manage at the organization.

    Args:
        provider (str):
        body (PutApiModelProvidersOrganizationByProviderBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PutApiModelProvidersOrganizationByProviderResponse200 | PutApiModelProvidersOrganizationByProviderResponse400 | PutApiModelProvidersOrganizationByProviderResponse401 | PutApiModelProvidersOrganizationByProviderResponse409 | PutApiModelProvidersOrganizationByProviderResponse422 | PutApiModelProvidersOrganizationByProviderResponse500]
    """

    kwargs = _get_kwargs(
        provider=provider,
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    provider: str,
    *,
    client: AuthenticatedClient,
    body: PutApiModelProvidersOrganizationByProviderBody,
) -> (
    PutApiModelProvidersOrganizationByProviderResponse200
    | PutApiModelProvidersOrganizationByProviderResponse400
    | PutApiModelProvidersOrganizationByProviderResponse401
    | PutApiModelProvidersOrganizationByProviderResponse409
    | PutApiModelProvidersOrganizationByProviderResponse422
    | PutApiModelProvidersOrganizationByProviderResponse500
    | None
):
    """Create or update an organization-level model provider. Secret fields left out, or sent masked, keep
    their stored value. Requires organization:manage at the organization.

    Args:
        provider (str):
        body (PutApiModelProvidersOrganizationByProviderBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PutApiModelProvidersOrganizationByProviderResponse200 | PutApiModelProvidersOrganizationByProviderResponse400 | PutApiModelProvidersOrganizationByProviderResponse401 | PutApiModelProvidersOrganizationByProviderResponse409 | PutApiModelProvidersOrganizationByProviderResponse422 | PutApiModelProvidersOrganizationByProviderResponse500
    """

    return (
        await asyncio_detailed(
            provider=provider,
            client=client,
            body=body,
        )
    ).parsed
