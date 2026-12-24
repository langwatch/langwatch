"""
Shared HTTP plumbing for the facades that drive REST routes directly, from
the gateway and webhook billing surfaces to teams and projects: error
mapping, path-segment quoting, and the two paginated walks.

One copy of each, because three copies of the error mapper drifted apart
once already and the surface that lost the 402 branch reported a plan
gate as an unexplained failure.
"""

import urllib.parse
from typing import Any, Callable, Dict, Iterator, Optional, Set

import httpx

from langwatch.api_errors import error_for_status
from langwatch.utils.exceptions import (
    extract_api_error_code,
    extract_api_error_detail,
)

IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"
"""The request header the control plane deduplicates creates on."""

IDEMPOTENT_REPLAY_HEADER = "X-Idempotent-Replay"
"""The response header a replayed create carries. Only ever ``"true"``, and
ABSENT rather than false on a first execution, so its presence is the whole
signal."""

MAX_CURSOR_WALK_PAGES = 1000
"""More pages than any real listing has, so passing it is evidence of a
page chain that never ends."""

# The 402 codes that mean credits or a budget ran out, worded as such.
_PAYMENT_SUMMARY = {
    "credits_required": "credits needed",
    "credits_exhausted": "out of credits",
    "pii_credits_required": "credits needed",
    "budget_exceeded": "budget spent",
}


def raise_for_status(response: httpx.Response, *, operation: str = "") -> None:
    """Raise a typed :class:`LangWatchApiError` for a refused request.

    The class follows the status and the ``code`` follows the platform, so a
    caller can catch broadly and branch narrowly. Matching on the message is
    never necessary: the message is prose and will change, the code will not.
    """
    if response.is_success:
        return
    status = response.status_code
    code = None
    detail = ""
    try:
        body = response.json()
        code = extract_api_error_code(body)
        detail = extract_api_error_detail(body)
    except Exception:
        body = response.text or ""
        detail = body
    label = f"{operation}: " if operation else ""
    # A 403 is not an authentication failure: the credential was read and
    # accepted, and the answer is that this call is not allowed with it. The
    # 401 wording would send the reader to rotate a key that is fine.
    # A 402 for money already spent is not a plan gate: name what ran out.
    summary = (_PAYMENT_SUMMARY.get(code) if status == 402 and code else None) or {
        400: "bad request",
        422: "bad request",
        401: "authentication failed",
        403: "not permitted",
        402: "plan does not include this surface",
        404: "not found",
        409: "conflicts with existing state",
    }.get(status) or (
        f"server error ({status})" if status >= 500 else f"unexpected status {status}"
    )
    message = f"{label}{summary}" + (f": {detail}" if detail else "")
    raise error_for_status(
        message, status=status, operation=operation, code=code, body=body
    )


def idempotency_headers(idempotency_key: Optional[str]) -> Dict[str, str]:
    """The header that makes a create safe to retry, or nothing at all.

    Callers that never pass a key must send no header: the unkeyed path stores
    no receipt and is left exactly as it was.
    """
    return {IDEMPOTENCY_KEY_HEADER: idempotency_key} if idempotency_key else {}


def note_idempotent_replay(
    response: httpx.Response, on_idempotent_replay: Optional[Callable[[], None]]
) -> None:
    """Tell a caller who asked that this answer came from a receipt rather
    than a fresh write, i.e. that this exact create had already succeeded.

    A callback rather than an extra key on the returned dict: the resource is
    identical either way, so nothing about handling it changes, and the
    returned dict is the wire's own envelope, which has no such key.
    """
    if on_idempotent_replay is None:
        return
    if response.headers.get(IDEMPOTENT_REPLAY_HEADER) == "true":
        on_idempotent_replay()


def quote_path_segment(value: str) -> str:
    """Percent-encode a caller-supplied id so it stays one path segment."""
    return urllib.parse.quote(value, safe="")


def walk_cursor_pages(
    fetch_page: Callable[[Optional[str]], Dict[str, Any]],
) -> Iterator[Dict[str, Any]]:
    """Yield every page of a cursor-paged list, in order.

    Whole pages rather than rows, so a caller can fold whatever else rides
    on the page (a ``spend_available`` flag, say) instead of losing it. The
    walk stops only when ``next_cursor`` comes back absent or null: a full
    page does not mean there is more and a short page does not mean there
    is no more, because some routes filter a page after reading it. A
    cursor served twice, or a chain that passes
    ``MAX_CURSOR_WALK_PAGES``, raises RuntimeError rather than looping
    forever or stopping quietly, since a silent stop is the truncation the
    walk exists to prevent.
    """
    served: Set[str] = set()
    cursor: Optional[str] = None
    pages = 0
    while True:
        page = fetch_page(cursor)
        pages += 1
        yield page
        next_cursor = page.get("next_cursor")
        if not next_cursor:
            return
        if next_cursor in served:
            raise RuntimeError(
                "the endpoint served the same page cursor twice, so the walk cannot advance"
            )
        if pages >= MAX_CURSOR_WALK_PAGES:
            raise RuntimeError(
                f"the walk passed {MAX_CURSOR_WALK_PAGES} pages without the cursor coming back null"
            )
        served.add(next_cursor)
        cursor = next_cursor


def walk_numbered_pages(
    fetch_page: Callable[[int], Dict[str, Any]],
) -> Iterator[Dict[str, Any]]:
    """Yield every page of a ``{data, pagination}`` list, in order.

    The management routes page by number and report the total, so the walk
    stops once the rows seen reach it. An empty page stops it too, which is
    what keeps a route that answers past the end from looping. Whole pages
    rather than rows, matching the cursor walk, so a caller can fold
    whatever else rides on the page.

    A page whose ``data`` is missing or is not a list raises RuntimeError
    here rather than reaching the caller, where reading the rows off it
    would fail as a bare KeyError or TypeError with nothing naming the
    malformed answer.
    """
    page_number = 1
    seen = 0
    while page_number <= MAX_CURSOR_WALK_PAGES:
        page = fetch_page(page_number)
        rows = page.get("data")
        if not isinstance(rows, list):
            raise RuntimeError(
                "the endpoint answered a page whose data is "
                f"{type(rows).__name__} rather than a list of rows"
            )
        yield page
        seen += len(rows)
        total = (page.get("pagination") or {}).get("total")
        if not rows or total is None or seen >= total:
            return
        page_number += 1
    raise RuntimeError(
        f"the walk passed {MAX_CURSOR_WALK_PAGES} pages without reaching the reported total"
    )
