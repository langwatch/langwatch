from typing import Any
from urllib.parse import quote

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.get_api_monitors_by_monitor_id_batches_response_200 import GetApiMonitorsByMonitorIdBatchesResponse200
from ...models.get_api_monitors_by_monitor_id_batches_response_404 import GetApiMonitorsByMonitorIdBatchesResponse404
from ...types import UNSET, Response, Unset, safe_http_status


def _get_kwargs(
    monitor_id: str,
    *,
    limit: int | Unset = 50,
) -> dict[str, Any]:

    params: dict[str, Any] = {}

    params["limit"] = limit

    params = {k: v for k, v in params.items() if v is not UNSET and v is not None}

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/api/v1/monitors/{monitor_id}/batches".format(
            monitor_id=quote(str(monitor_id), safe=""),
        ),
        "params": params,
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404 | None:
    if response.status_code == 200:
        response_200 = GetApiMonitorsByMonitorIdBatchesResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 404:
        response_404 = GetApiMonitorsByMonitorIdBatchesResponse404.from_dict(response.json())

        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404]:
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
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    limit: int | Unset = 50,
) -> Response[GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404]:
    """List a batch evaluation's batches

     List the batches of an online evaluation at batch level, newest first: the period each one read, its
    status, and how many items it matched, sent, judged, skipped and failed. Times are epoch
    milliseconds. Error text is left out, and `contentHidden` is true, for a key the project's captured
    content is hidden from.

    Args:
        monitor_id (str):
        limit (int | Unset):  Default: 50.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404]
    """

    kwargs = _get_kwargs(
        monitor_id=monitor_id,
        limit=limit,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    limit: int | Unset = 50,
) -> GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404 | None:
    """List a batch evaluation's batches

     List the batches of an online evaluation at batch level, newest first: the period each one read, its
    status, and how many items it matched, sent, judged, skipped and failed. Times are epoch
    milliseconds. Error text is left out, and `contentHidden` is true, for a key the project's captured
    content is hidden from.

    Args:
        monitor_id (str):
        limit (int | Unset):  Default: 50.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404
    """

    return sync_detailed(
        monitor_id=monitor_id,
        client=client,
        limit=limit,
    ).parsed


async def asyncio_detailed(
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    limit: int | Unset = 50,
) -> Response[GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404]:
    """List a batch evaluation's batches

     List the batches of an online evaluation at batch level, newest first: the period each one read, its
    status, and how many items it matched, sent, judged, skipped and failed. Times are epoch
    milliseconds. Error text is left out, and `contentHidden` is true, for a key the project's captured
    content is hidden from.

    Args:
        monitor_id (str):
        limit (int | Unset):  Default: 50.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404]
    """

    kwargs = _get_kwargs(
        monitor_id=monitor_id,
        limit=limit,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    limit: int | Unset = 50,
) -> GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404 | None:
    """List a batch evaluation's batches

     List the batches of an online evaluation at batch level, newest first: the period each one read, its
    status, and how many items it matched, sent, judged, skipped and failed. Times are epoch
    milliseconds. Error text is left out, and `contentHidden` is true, for a key the project's captured
    content is hidden from.

    Args:
        monitor_id (str):
        limit (int | Unset):  Default: 50.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsByMonitorIdBatchesResponse200 | GetApiMonitorsByMonitorIdBatchesResponse404
    """

    return (
        await asyncio_detailed(
            monitor_id=monitor_id,
            client=client,
            limit=limit,
        )
    ).parsed
