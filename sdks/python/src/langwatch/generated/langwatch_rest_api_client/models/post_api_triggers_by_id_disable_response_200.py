from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_triggers_by_id_disable_response_200_action import PostApiTriggersByIdDisableResponse200Action
from ..models.post_api_triggers_by_id_disable_response_200_alert_type_type_0 import (
    PostApiTriggersByIdDisableResponse200AlertTypeType0,
)
from ..models.post_api_triggers_by_id_disable_response_200_kind import PostApiTriggersByIdDisableResponse200Kind

if TYPE_CHECKING:
    from ..models.post_api_triggers_by_id_disable_response_200_action_params import (
        PostApiTriggersByIdDisableResponse200ActionParams,
    )
    from ..models.post_api_triggers_by_id_disable_response_200_filters import (
        PostApiTriggersByIdDisableResponse200Filters,
    )
    from ..models.post_api_triggers_by_id_disable_response_200_graph_alert_type_0 import (
        PostApiTriggersByIdDisableResponse200GraphAlertType0,
    )
    from ..models.post_api_triggers_by_id_disable_response_200_report_type_0 import (
        PostApiTriggersByIdDisableResponse200ReportType0,
    )
    from ..models.post_api_triggers_by_id_disable_response_200_templates import (
        PostApiTriggersByIdDisableResponse200Templates,
    )
    from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_0 import (
        PostApiTriggersByIdDisableResponse200ValueAlertType0Type0,
    )
    from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_1 import (
        PostApiTriggersByIdDisableResponse200ValueAlertType0Type1,
    )


T = TypeVar("T", bound="PostApiTriggersByIdDisableResponse200")


@_attrs_define
class PostApiTriggersByIdDisableResponse200:
    """
    Attributes:
        id (str):
        name (str):
        action (PostApiTriggersByIdDisableResponse200Action):
        action_params (PostApiTriggersByIdDisableResponse200ActionParams): Where this automation delivers, with every
            credential value replaced by the `[redacted]` placeholder. Which channel is configured, which destination is set
            and which header names are in play all survive; the values never leave; a Slack automation names its connection
            by `slackIntegrationId` and carries no secret. Sending the placeholder back on an update keeps the stored value.
            The rule this automation fires by is not here: it is stated in `graphAlert` or `report`, and sending it in this
            field is refused.
        graph_alert (None | PostApiTriggersByIdDisableResponse200GraphAlertType0): The rule an alert fires by. Null for
            anything that is not one.
        report (None | PostApiTriggersByIdDisableResponse200ReportType0): What a report renders and when. Null for
            anything else.
        value_alert (None | PostApiTriggersByIdDisableResponse200ValueAlertType0Type0 |
            PostApiTriggersByIdDisableResponse200ValueAlertType0Type1): The rule an alert on a query's value fires by. Null
            for anything else.
        filters (PostApiTriggersByIdDisableResponse200Filters):
        filter_query (None | str):
        query (None | str): The LangWatchQL statement this automation matches by.
        monitor_id (None | str): The online evaluation it follows up on.
        paused_with_evaluation (bool): True while the online evaluation it follows up on is paused, by hand, by its
            error rate or until its daily cap resets. It sends nothing then. Derived, never written.
        kind (PostApiTriggersByIdDisableResponse200Kind): What this automation is about: matching traces, a metric
            crossing a threshold, or a schedule.
        custom_graph_id (None | str):
        notification_cadence (None | str):
        trace_debounce_ms (float | None):
        templates (PostApiTriggersByIdDisableResponse200Templates): The Liquid templates this automation's message is
            rendered from. Absent fields render the LangWatch default for the channel.
        active (bool):
        message (None | str):
        alert_type (None | PostApiTriggersByIdDisableResponse200AlertTypeType0):
        created_at (str):
        updated_at (str):
        platform_url (str):
    """

    id: str
    name: str
    action: PostApiTriggersByIdDisableResponse200Action
    action_params: PostApiTriggersByIdDisableResponse200ActionParams
    graph_alert: None | PostApiTriggersByIdDisableResponse200GraphAlertType0
    report: None | PostApiTriggersByIdDisableResponse200ReportType0
    value_alert: (
        None
        | PostApiTriggersByIdDisableResponse200ValueAlertType0Type0
        | PostApiTriggersByIdDisableResponse200ValueAlertType0Type1
    )
    filters: PostApiTriggersByIdDisableResponse200Filters
    filter_query: None | str
    query: None | str
    monitor_id: None | str
    paused_with_evaluation: bool
    kind: PostApiTriggersByIdDisableResponse200Kind
    custom_graph_id: None | str
    notification_cadence: None | str
    trace_debounce_ms: float | None
    templates: PostApiTriggersByIdDisableResponse200Templates
    active: bool
    message: None | str
    alert_type: None | PostApiTriggersByIdDisableResponse200AlertTypeType0
    created_at: str
    updated_at: str
    platform_url: str

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_triggers_by_id_disable_response_200_graph_alert_type_0 import (
            PostApiTriggersByIdDisableResponse200GraphAlertType0,
        )
        from ..models.post_api_triggers_by_id_disable_response_200_report_type_0 import (
            PostApiTriggersByIdDisableResponse200ReportType0,
        )
        from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_0 import (
            PostApiTriggersByIdDisableResponse200ValueAlertType0Type0,
        )
        from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_1 import (
            PostApiTriggersByIdDisableResponse200ValueAlertType0Type1,
        )

        id = self.id

        name = self.name

        action = self.action.value

        action_params = self.action_params.to_dict()

        graph_alert: dict[str, Any] | None
        if isinstance(self.graph_alert, PostApiTriggersByIdDisableResponse200GraphAlertType0):
            graph_alert = self.graph_alert.to_dict()
        else:
            graph_alert = self.graph_alert

        report: dict[str, Any] | None
        if isinstance(self.report, PostApiTriggersByIdDisableResponse200ReportType0):
            report = self.report.to_dict()
        else:
            report = self.report

        value_alert: dict[str, Any] | None
        if isinstance(self.value_alert, PostApiTriggersByIdDisableResponse200ValueAlertType0Type0):
            value_alert = self.value_alert.to_dict()
        elif isinstance(self.value_alert, PostApiTriggersByIdDisableResponse200ValueAlertType0Type1):
            value_alert = self.value_alert.to_dict()
        else:
            value_alert = self.value_alert

        filters = self.filters.to_dict()

        filter_query: None | str
        filter_query = self.filter_query

        query: None | str
        query = self.query

        monitor_id: None | str
        monitor_id = self.monitor_id

        paused_with_evaluation = self.paused_with_evaluation

        kind = self.kind.value

        custom_graph_id: None | str
        custom_graph_id = self.custom_graph_id

        notification_cadence: None | str
        notification_cadence = self.notification_cadence

        trace_debounce_ms: float | None
        trace_debounce_ms = self.trace_debounce_ms

        templates = self.templates.to_dict()

        active = self.active

        message: None | str
        message = self.message

        alert_type: None | str
        if isinstance(self.alert_type, PostApiTriggersByIdDisableResponse200AlertTypeType0):
            alert_type = self.alert_type.value
        else:
            alert_type = self.alert_type

        created_at = self.created_at

        updated_at = self.updated_at

        platform_url = self.platform_url

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "name": name,
                "action": action,
                "actionParams": action_params,
                "graphAlert": graph_alert,
                "report": report,
                "valueAlert": value_alert,
                "filters": filters,
                "filterQuery": filter_query,
                "query": query,
                "monitorId": monitor_id,
                "pausedWithEvaluation": paused_with_evaluation,
                "kind": kind,
                "customGraphId": custom_graph_id,
                "notificationCadence": notification_cadence,
                "traceDebounceMs": trace_debounce_ms,
                "templates": templates,
                "active": active,
                "message": message,
                "alertType": alert_type,
                "createdAt": created_at,
                "updatedAt": updated_at,
                "platformUrl": platform_url,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_triggers_by_id_disable_response_200_action_params import (
            PostApiTriggersByIdDisableResponse200ActionParams,
        )
        from ..models.post_api_triggers_by_id_disable_response_200_filters import (
            PostApiTriggersByIdDisableResponse200Filters,
        )
        from ..models.post_api_triggers_by_id_disable_response_200_graph_alert_type_0 import (
            PostApiTriggersByIdDisableResponse200GraphAlertType0,
        )
        from ..models.post_api_triggers_by_id_disable_response_200_report_type_0 import (
            PostApiTriggersByIdDisableResponse200ReportType0,
        )
        from ..models.post_api_triggers_by_id_disable_response_200_templates import (
            PostApiTriggersByIdDisableResponse200Templates,
        )
        from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_0 import (
            PostApiTriggersByIdDisableResponse200ValueAlertType0Type0,
        )
        from ..models.post_api_triggers_by_id_disable_response_200_value_alert_type_0_type_1 import (
            PostApiTriggersByIdDisableResponse200ValueAlertType0Type1,
        )

        d = dict(src_dict)
        id = d.pop("id")

        name = d.pop("name")

        action = PostApiTriggersByIdDisableResponse200Action(d.pop("action"))

        action_params = PostApiTriggersByIdDisableResponse200ActionParams.from_dict(d.pop("actionParams"))

        def _parse_graph_alert(data: object) -> None | PostApiTriggersByIdDisableResponse200GraphAlertType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                graph_alert_type_0 = PostApiTriggersByIdDisableResponse200GraphAlertType0.from_dict(data)

                return graph_alert_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiTriggersByIdDisableResponse200GraphAlertType0, data)

        graph_alert = _parse_graph_alert(d.pop("graphAlert"))

        def _parse_report(data: object) -> None | PostApiTriggersByIdDisableResponse200ReportType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                report_type_0 = PostApiTriggersByIdDisableResponse200ReportType0.from_dict(data)

                return report_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiTriggersByIdDisableResponse200ReportType0, data)

        report = _parse_report(d.pop("report"))

        def _parse_value_alert(
            data: object,
        ) -> (
            None
            | PostApiTriggersByIdDisableResponse200ValueAlertType0Type0
            | PostApiTriggersByIdDisableResponse200ValueAlertType0Type1
        ):
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                value_alert_type_0_type_0 = PostApiTriggersByIdDisableResponse200ValueAlertType0Type0.from_dict(data)

                return value_alert_type_0_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                value_alert_type_0_type_1 = PostApiTriggersByIdDisableResponse200ValueAlertType0Type1.from_dict(data)

                return value_alert_type_0_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(
                None
                | PostApiTriggersByIdDisableResponse200ValueAlertType0Type0
                | PostApiTriggersByIdDisableResponse200ValueAlertType0Type1,
                data,
            )

        value_alert = _parse_value_alert(d.pop("valueAlert"))

        filters = PostApiTriggersByIdDisableResponse200Filters.from_dict(d.pop("filters"))

        def _parse_filter_query(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        filter_query = _parse_filter_query(d.pop("filterQuery"))

        def _parse_query(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        query = _parse_query(d.pop("query"))

        def _parse_monitor_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        monitor_id = _parse_monitor_id(d.pop("monitorId"))

        paused_with_evaluation = d.pop("pausedWithEvaluation")

        kind = PostApiTriggersByIdDisableResponse200Kind(d.pop("kind"))

        def _parse_custom_graph_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        custom_graph_id = _parse_custom_graph_id(d.pop("customGraphId"))

        def _parse_notification_cadence(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        notification_cadence = _parse_notification_cadence(d.pop("notificationCadence"))

        def _parse_trace_debounce_ms(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        trace_debounce_ms = _parse_trace_debounce_ms(d.pop("traceDebounceMs"))

        templates = PostApiTriggersByIdDisableResponse200Templates.from_dict(d.pop("templates"))

        active = d.pop("active")

        def _parse_message(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        message = _parse_message(d.pop("message"))

        def _parse_alert_type(data: object) -> None | PostApiTriggersByIdDisableResponse200AlertTypeType0:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                alert_type_type_0 = PostApiTriggersByIdDisableResponse200AlertTypeType0(data)

                return alert_type_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiTriggersByIdDisableResponse200AlertTypeType0, data)

        alert_type = _parse_alert_type(d.pop("alertType"))

        created_at = d.pop("createdAt")

        updated_at = d.pop("updatedAt")

        platform_url = d.pop("platformUrl")

        post_api_triggers_by_id_disable_response_200 = cls(
            id=id,
            name=name,
            action=action,
            action_params=action_params,
            graph_alert=graph_alert,
            report=report,
            value_alert=value_alert,
            filters=filters,
            filter_query=filter_query,
            query=query,
            monitor_id=monitor_id,
            paused_with_evaluation=paused_with_evaluation,
            kind=kind,
            custom_graph_id=custom_graph_id,
            notification_cadence=notification_cadence,
            trace_debounce_ms=trace_debounce_ms,
            templates=templates,
            active=active,
            message=message,
            alert_type=alert_type,
            created_at=created_at,
            updated_at=updated_at,
            platform_url=platform_url,
        )

        return post_api_triggers_by_id_disable_response_200
