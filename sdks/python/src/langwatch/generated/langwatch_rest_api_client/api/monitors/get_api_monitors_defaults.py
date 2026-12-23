from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.get_api_monitors_defaults_level import GetApiMonitorsDefaultsLevel
from ...models.get_api_monitors_defaults_response_200 import GetApiMonitorsDefaultsResponse200
from ...models.get_api_monitors_defaults_response_404 import GetApiMonitorsDefaultsResponse404
from ...types import UNSET, Response, Unset, safe_http_status


def _get_kwargs(
    *,
    level: GetApiMonitorsDefaultsLevel | Unset = GetApiMonitorsDefaultsLevel.TRACE,
    evaluator_id: str | Unset = UNSET,
) -> dict[str, Any]:

    params: dict[str, Any] = {}

    json_level: str | Unset = UNSET
    if not isinstance(level, Unset):
        json_level = level.value

    params["level"] = json_level

    params["evaluatorId"] = evaluator_id

    params = {k: v for k, v in params.items() if v is not UNSET and v is not None}

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/api/v1/monitors/defaults",
        "params": params,
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404 | None:
    if response.status_code == 200:
        response_200 = GetApiMonitorsDefaultsResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 404:
        response_404 = GetApiMonitorsDefaultsResponse404.from_dict(response.json())

        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404]:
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
    *,
    client: AuthenticatedClient,
    level: GetApiMonitorsDefaultsLevel | Unset = GetApiMonitorsDefaultsLevel.TRACE,
    evaluator_id: str | Unset = UNSET,
) -> Response[GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404]:
    """Get the default query

     Get the query and end rule the online evaluation editor starts with at a level: the live
    application's traffic only, without simulations, experiments or other tests. Create does not apply
    them by itself: send `query` (and `endRule` at level conversation) to use them. With `evaluatorId`
    the answer also carries the evaluator's checkType and the names it reads from the query.

    Args:
        level (GetApiMonitorsDefaultsLevel | Unset):  Default: GetApiMonitorsDefaultsLevel.TRACE.
        evaluator_id (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404]
    """

    kwargs = _get_kwargs(
        level=level,
        evaluator_id=evaluator_id,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    *,
    client: AuthenticatedClient,
    level: GetApiMonitorsDefaultsLevel | Unset = GetApiMonitorsDefaultsLevel.TRACE,
    evaluator_id: str | Unset = UNSET,
) -> GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404 | None:
    """Get the default query

     Get the query and end rule the online evaluation editor starts with at a level: the live
    application's traffic only, without simulations, experiments or other tests. Create does not apply
    them by itself: send `query` (and `endRule` at level conversation) to use them. With `evaluatorId`
    the answer also carries the evaluator's checkType and the names it reads from the query.

    Args:
        level (GetApiMonitorsDefaultsLevel | Unset):  Default: GetApiMonitorsDefaultsLevel.TRACE.
        evaluator_id (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404
    """

    return sync_detailed(
        client=client,
        level=level,
        evaluator_id=evaluator_id,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    level: GetApiMonitorsDefaultsLevel | Unset = GetApiMonitorsDefaultsLevel.TRACE,
    evaluator_id: str | Unset = UNSET,
) -> Response[GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404]:
    """Get the default query

     Get the query and end rule the online evaluation editor starts with at a level: the live
    application's traffic only, without simulations, experiments or other tests. Create does not apply
    them by itself: send `query` (and `endRule` at level conversation) to use them. With `evaluatorId`
    the answer also carries the evaluator's checkType and the names it reads from the query.

    Args:
        level (GetApiMonitorsDefaultsLevel | Unset):  Default: GetApiMonitorsDefaultsLevel.TRACE.
        evaluator_id (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404]
    """

    kwargs = _get_kwargs(
        level=level,
        evaluator_id=evaluator_id,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    level: GetApiMonitorsDefaultsLevel | Unset = GetApiMonitorsDefaultsLevel.TRACE,
    evaluator_id: str | Unset = UNSET,
) -> GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404 | None:
    """Get the default query

     Get the query and end rule the online evaluation editor starts with at a level: the live
    application's traffic only, without simulations, experiments or other tests. Create does not apply
    them by itself: send `query` (and `endRule` at level conversation) to use them. With `evaluatorId`
    the answer also carries the evaluator's checkType and the names it reads from the query.

    Args:
        level (GetApiMonitorsDefaultsLevel | Unset):  Default: GetApiMonitorsDefaultsLevel.TRACE.
        evaluator_id (str | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsDefaultsResponse200 | GetApiMonitorsDefaultsResponse404
    """

    return (
        await asyncio_detailed(
            client=client,
            level=level,
            evaluator_id=evaluator_id,
        )
    ).parsed
