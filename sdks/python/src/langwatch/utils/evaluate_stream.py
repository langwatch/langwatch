"""Read an evaluate answer that the server may send as an event stream.

The evaluate route keeps a slow judge's connection alive past an edge proxy's
idle cutoff when the caller asks for ``text/event-stream``: it sends a comment
every 25 seconds, then one ``result`` event whose data is
``{"status": <HTTP status>, "body": <the JSON answer>}``. A server that predates
the stream ignores the header and answers plain JSON, which passes through.
"""

import json
import re
from typing import Any, Dict, Optional

import httpx

EVALUATE_ACCEPT = "text/event-stream, application/json;q=0.9"

_SSE_LINE_BREAK = re.compile(r"\r\n|\r|\n")

_STREAM_ENDED_EARLY = {
    "error": "The evaluation stream ended before its result arrived.",
    "retryable": True,
}


def _result_event_data(text: str) -> Optional[Dict[str, Any]]:
    event: Optional[str] = None
    data_lines: list[str] = []
    for line in _SSE_LINE_BREAK.split(text) + [""]:
        if line == "":
            if event == "result" and data_lines:
                try:
                    parsed = json.loads("\n".join(data_lines))
                except ValueError:
                    return None
                return parsed if isinstance(parsed, dict) else None
            event, data_lines = None, []
        elif line.startswith(":"):
            continue
        elif line.startswith("event:"):
            event = line[len("event:") :].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:") :].lstrip())
    return None


def settled_evaluate_response(response: httpx.Response) -> httpx.Response:
    """The answer as a plain JSON response with its own status, streamed or not.

    A stream that closes without a result reads as a retryable 502, so the
    caller's transient-error retry sends the evaluation again.
    """
    headers = getattr(response, "headers", None)
    content_type = headers.get("content-type", "") if headers is not None else ""
    if not (isinstance(content_type, str) and content_type.startswith("text/event-stream")):
        return response

    payload = _result_event_data(response.text)
    status = 502
    body: Any = _STREAM_ENDED_EARLY
    if payload is not None and isinstance(payload.get("status"), int):
        status = payload["status"]
        body = payload.get("body")

    return httpx.Response(
        status_code=status,
        content=json.dumps(body).encode("utf-8"),
        headers={"content-type": "application/json"},
        request=response.request,
    )
