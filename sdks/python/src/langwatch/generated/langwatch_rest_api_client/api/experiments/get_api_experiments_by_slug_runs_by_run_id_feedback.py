from typing import Any, cast
from urllib.parse import quote

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.get_api_experiments_by_slug_runs_by_run_id_feedback_response_200 import (
    GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200,
)
from ...types import Response, safe_http_status


def _get_kwargs(
    experiment_slug: str,
    run_id: str,
) -> dict[str, Any]:

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/api/v1/experiments/{experiment_slug}/runs/{run_id}/feedback".format(
            experiment_slug=quote(str(experiment_slug), safe=""),
            run_id=quote(str(run_id), safe=""),
        ),
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200 | None:
    if response.status_code == 200:
        response_200 = GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 401:
        response_401 = cast(Any, None)
        return response_401

    if response.status_code == 404:
        response_404 = cast(Any, None)
        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200]:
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
    experiment_slug: str,
    run_id: str,
    *,
    client: AuthenticatedClient,
) -> Response[Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200]:
    """Read the feedback on a run

     The thumbs and comments people left on this run's outputs, newest first. Only verdicts on outputs
    the run still holds are returned: a cell that was run again starts without one.

    Args:
        experiment_slug (str):
        run_id (str):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200]
    """

    kwargs = _get_kwargs(
        experiment_slug=experiment_slug,
        run_id=run_id,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    experiment_slug: str,
    run_id: str,
    *,
    client: AuthenticatedClient,
) -> Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200 | None:
    """Read the feedback on a run

     The thumbs and comments people left on this run's outputs, newest first. Only verdicts on outputs
    the run still holds are returned: a cell that was run again starts without one.

    Args:
        experiment_slug (str):
        run_id (str):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200
    """

    return sync_detailed(
        experiment_slug=experiment_slug,
        run_id=run_id,
        client=client,
    ).parsed


async def asyncio_detailed(
    experiment_slug: str,
    run_id: str,
    *,
    client: AuthenticatedClient,
) -> Response[Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200]:
    """Read the feedback on a run

     The thumbs and comments people left on this run's outputs, newest first. Only verdicts on outputs
    the run still holds are returned: a cell that was run again starts without one.

    Args:
        experiment_slug (str):
        run_id (str):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200]
    """

    kwargs = _get_kwargs(
        experiment_slug=experiment_slug,
        run_id=run_id,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    experiment_slug: str,
    run_id: str,
    *,
    client: AuthenticatedClient,
) -> Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200 | None:
    """Read the feedback on a run

     The thumbs and comments people left on this run's outputs, newest first. Only verdicts on outputs
    the run still holds are returned: a cell that was run again starts without one.

    Args:
        experiment_slug (str):
        run_id (str):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Any | GetApiExperimentsBySlugRunsByRunIdFeedbackResponse200
    """

    return (
        await asyncio_detailed(
            experiment_slug=experiment_slug,
            run_id=run_id,
            client=client,
        )
    ).parsed
