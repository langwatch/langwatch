from typing import Any
from urllib.parse import quote

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.get_api_monitors_by_monitor_id_results_latest_failed import GetApiMonitorsByMonitorIdResultsLatestFailed
from ...models.get_api_monitors_by_monitor_id_results_latest_response_200 import (
    GetApiMonitorsByMonitorIdResultsLatestResponse200,
)
from ...models.get_api_monitors_by_monitor_id_results_latest_response_404 import (
    GetApiMonitorsByMonitorIdResultsLatestResponse404,
)
from ...types import UNSET, Response, Unset, safe_http_status


def _get_kwargs(
    monitor_id: str,
    *,
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    limit: int | Unset = 10,
    failed: GetApiMonitorsByMonitorIdResultsLatestFailed | Unset = UNSET,
) -> dict[str, Any]:

    params: dict[str, Any] = {}

    params["days"] = days

    params["start"] = start

    params["end"] = end

    params["limit"] = limit

    json_failed: str | Unset = UNSET
    if not isinstance(failed, Unset):
        json_failed = failed.value

    params["failed"] = json_failed

    params = {k: v for k, v in params.items() if v is not UNSET and v is not None}

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/api/v1/monitors/{monitor_id}/results/latest".format(
            monitor_id=quote(str(monitor_id), safe=""),
        ),
        "params": params,
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404 | None:
    if response.status_code == 200:
        response_200 = GetApiMonitorsByMonitorIdResultsLatestResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 404:
        response_404 = GetApiMonitorsByMonitorIdResultsLatestResponse404.from_dict(response.json())

        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404]:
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
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    limit: int | Unset = 10,
    failed: GetApiMonitorsByMonitorIdResultsLatestFailed | Unset = UNSET,
) -> Response[GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404]:
    """List an online evaluation's latest results

     List one online evaluation's newest results, each with its trace, conversation, status and verdict,
    score or label. Send failed=true to list only what answered fail or ended with an error. Times are
    epoch milliseconds. Details and error text are left out, and `contentHidden` is true, for a key the
    project's captured content is hidden from.

    Args:
        monitor_id (str):
        days (int | Unset):
        start (int | Unset):
        end (int | Unset):
        limit (int | Unset):  Default: 10.
        failed (GetApiMonitorsByMonitorIdResultsLatestFailed | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404]
    """

    kwargs = _get_kwargs(
        monitor_id=monitor_id,
        days=days,
        start=start,
        end=end,
        limit=limit,
        failed=failed,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    limit: int | Unset = 10,
    failed: GetApiMonitorsByMonitorIdResultsLatestFailed | Unset = UNSET,
) -> GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404 | None:
    """List an online evaluation's latest results

     List one online evaluation's newest results, each with its trace, conversation, status and verdict,
    score or label. Send failed=true to list only what answered fail or ended with an error. Times are
    epoch milliseconds. Details and error text are left out, and `contentHidden` is true, for a key the
    project's captured content is hidden from.

    Args:
        monitor_id (str):
        days (int | Unset):
        start (int | Unset):
        end (int | Unset):
        limit (int | Unset):  Default: 10.
        failed (GetApiMonitorsByMonitorIdResultsLatestFailed | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404
    """

    return sync_detailed(
        monitor_id=monitor_id,
        client=client,
        days=days,
        start=start,
        end=end,
        limit=limit,
        failed=failed,
    ).parsed


async def asyncio_detailed(
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    limit: int | Unset = 10,
    failed: GetApiMonitorsByMonitorIdResultsLatestFailed | Unset = UNSET,
) -> Response[GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404]:
    """List an online evaluation's latest results

     List one online evaluation's newest results, each with its trace, conversation, status and verdict,
    score or label. Send failed=true to list only what answered fail or ended with an error. Times are
    epoch milliseconds. Details and error text are left out, and `contentHidden` is true, for a key the
    project's captured content is hidden from.

    Args:
        monitor_id (str):
        days (int | Unset):
        start (int | Unset):
        end (int | Unset):
        limit (int | Unset):  Default: 10.
        failed (GetApiMonitorsByMonitorIdResultsLatestFailed | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404]
    """

    kwargs = _get_kwargs(
        monitor_id=monitor_id,
        days=days,
        start=start,
        end=end,
        limit=limit,
        failed=failed,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    monitor_id: str,
    *,
    client: AuthenticatedClient,
    days: int | Unset = UNSET,
    start: int | Unset = UNSET,
    end: int | Unset = UNSET,
    limit: int | Unset = 10,
    failed: GetApiMonitorsByMonitorIdResultsLatestFailed | Unset = UNSET,
) -> GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404 | None:
    """List an online evaluation's latest results

     List one online evaluation's newest results, each with its trace, conversation, status and verdict,
    score or label. Send failed=true to list only what answered fail or ended with an error. Times are
    epoch milliseconds. Details and error text are left out, and `contentHidden` is true, for a key the
    project's captured content is hidden from.

    Args:
        monitor_id (str):
        days (int | Unset):
        start (int | Unset):
        end (int | Unset):
        limit (int | Unset):  Default: 10.
        failed (GetApiMonitorsByMonitorIdResultsLatestFailed | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        GetApiMonitorsByMonitorIdResultsLatestResponse200 | GetApiMonitorsByMonitorIdResultsLatestResponse404
    """

    return (
        await asyncio_detailed(
            monitor_id=monitor_id,
            client=client,
            days=days,
            start=start,
            end=end,
            limit=limit,
            failed=failed,
        )
    ).parsed
