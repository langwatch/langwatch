from typing import Any
from urllib.parse import quote

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_model_providers_organization_by_provider_body import (
    PostApiModelProvidersOrganizationByProviderBody,
)
from ...models.post_api_model_providers_organization_by_provider_response_201 import (
    PostApiModelProvidersOrganizationByProviderResponse201,
)
from ...models.post_api_model_providers_organization_by_provider_response_400 import (
    PostApiModelProvidersOrganizationByProviderResponse400,
)
from ...models.post_api_model_providers_organization_by_provider_response_401 import (
    PostApiModelProvidersOrganizationByProviderResponse401,
)
from ...models.post_api_model_providers_organization_by_provider_response_422 import (
    PostApiModelProvidersOrganizationByProviderResponse422,
)
from ...models.post_api_model_providers_organization_by_provider_response_500 import (
    PostApiModelProvidersOrganizationByProviderResponse500,
)
from ...types import Response, safe_http_status


def _get_kwargs(
    provider: str,
    *,
    body: PostApiModelProvidersOrganizationByProviderBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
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
    PostApiModelProvidersOrganizationByProviderResponse201
    | PostApiModelProvidersOrganizationByProviderResponse400
    | PostApiModelProvidersOrganizationByProviderResponse401
    | PostApiModelProvidersOrganizationByProviderResponse422
    | PostApiModelProvidersOrganizationByProviderResponse500
    | None
):
    if response.status_code == 201:
        response_201 = PostApiModelProvidersOrganizationByProviderResponse201.from_dict(response.json())

        return response_201

    if response.status_code == 400:
        response_400 = PostApiModelProvidersOrganizationByProviderResponse400.from_dict(response.json())

        return response_400

    if response.status_code == 401:
        response_401 = PostApiModelProvidersOrganizationByProviderResponse401.from_dict(response.json())

        return response_401

    if response.status_code == 422:
        response_422 = PostApiModelProvidersOrganizationByProviderResponse422.from_dict(response.json())

        return response_422

    if response.status_code == 500:
        response_500 = PostApiModelProvidersOrganizationByProviderResponse500.from_dict(response.json())

        return response_500

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    PostApiModelProvidersOrganizationByProviderResponse201
    | PostApiModelProvidersOrganizationByProviderResponse400
    | PostApiModelProvidersOrganizationByProviderResponse401
    | PostApiModelProvidersOrganizationByProviderResponse422
    | PostApiModelProvidersOrganizationByProviderResponse500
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
    body: PostApiModelProvidersOrganizationByProviderBody,
) -> Response[
    PostApiModelProvidersOrganizationByProviderResponse201
    | PostApiModelProvidersOrganizationByProviderResponse400
    | PostApiModelProvidersOrganizationByProviderResponse401
    | PostApiModelProvidersOrganizationByProviderResponse422
    | PostApiModelProvidersOrganizationByProviderResponse500
]:
    """Add a model provider to the organization, next to any it already holds of the same provider. Never
    changes an existing one. `scopes` lists everywhere it applies, any mix of the organization, its
    teams and its projects; left out, it applies to the whole organization. Requires organization:manage
    at the organization, and write access at every scope named.

    Args:
        provider (str):
        body (PostApiModelProvidersOrganizationByProviderBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiModelProvidersOrganizationByProviderResponse201 | PostApiModelProvidersOrganizationByProviderResponse400 | PostApiModelProvidersOrganizationByProviderResponse401 | PostApiModelProvidersOrganizationByProviderResponse422 | PostApiModelProvidersOrganizationByProviderResponse500]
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
    body: PostApiModelProvidersOrganizationByProviderBody,
) -> (
    PostApiModelProvidersOrganizationByProviderResponse201
    | PostApiModelProvidersOrganizationByProviderResponse400
    | PostApiModelProvidersOrganizationByProviderResponse401
    | PostApiModelProvidersOrganizationByProviderResponse422
    | PostApiModelProvidersOrganizationByProviderResponse500
    | None
):
    """Add a model provider to the organization, next to any it already holds of the same provider. Never
    changes an existing one. `scopes` lists everywhere it applies, any mix of the organization, its
    teams and its projects; left out, it applies to the whole organization. Requires organization:manage
    at the organization, and write access at every scope named.

    Args:
        provider (str):
        body (PostApiModelProvidersOrganizationByProviderBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiModelProvidersOrganizationByProviderResponse201 | PostApiModelProvidersOrganizationByProviderResponse400 | PostApiModelProvidersOrganizationByProviderResponse401 | PostApiModelProvidersOrganizationByProviderResponse422 | PostApiModelProvidersOrganizationByProviderResponse500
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
    body: PostApiModelProvidersOrganizationByProviderBody,
) -> Response[
    PostApiModelProvidersOrganizationByProviderResponse201
    | PostApiModelProvidersOrganizationByProviderResponse400
    | PostApiModelProvidersOrganizationByProviderResponse401
    | PostApiModelProvidersOrganizationByProviderResponse422
    | PostApiModelProvidersOrganizationByProviderResponse500
]:
    """Add a model provider to the organization, next to any it already holds of the same provider. Never
    changes an existing one. `scopes` lists everywhere it applies, any mix of the organization, its
    teams and its projects; left out, it applies to the whole organization. Requires organization:manage
    at the organization, and write access at every scope named.

    Args:
        provider (str):
        body (PostApiModelProvidersOrganizationByProviderBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiModelProvidersOrganizationByProviderResponse201 | PostApiModelProvidersOrganizationByProviderResponse400 | PostApiModelProvidersOrganizationByProviderResponse401 | PostApiModelProvidersOrganizationByProviderResponse422 | PostApiModelProvidersOrganizationByProviderResponse500]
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
    body: PostApiModelProvidersOrganizationByProviderBody,
) -> (
    PostApiModelProvidersOrganizationByProviderResponse201
    | PostApiModelProvidersOrganizationByProviderResponse400
    | PostApiModelProvidersOrganizationByProviderResponse401
    | PostApiModelProvidersOrganizationByProviderResponse422
    | PostApiModelProvidersOrganizationByProviderResponse500
    | None
):
    """Add a model provider to the organization, next to any it already holds of the same provider. Never
    changes an existing one. `scopes` lists everywhere it applies, any mix of the organization, its
    teams and its projects; left out, it applies to the whole organization. Requires organization:manage
    at the organization, and write access at every scope named.

    Args:
        provider (str):
        body (PostApiModelProvidersOrganizationByProviderBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiModelProvidersOrganizationByProviderResponse201 | PostApiModelProvidersOrganizationByProviderResponse400 | PostApiModelProvidersOrganizationByProviderResponse401 | PostApiModelProvidersOrganizationByProviderResponse422 | PostApiModelProvidersOrganizationByProviderResponse500
    """

    return (
        await asyncio_detailed(
            provider=provider,
            client=client,
            body=body,
        )
    ).parsed
