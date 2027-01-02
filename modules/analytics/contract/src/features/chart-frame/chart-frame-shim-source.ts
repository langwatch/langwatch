/**
 * The frame-side shim, as a string of plain JavaScript inlined ahead of any
 * module system inside a sandboxed `srcdoc` iframe. Activates author code
 * only after `lw:init` delivers its context, so `LW.params` reads synchronously.
 */

import {
  CHART_SERIES_TOKENS,
  CHART_STYLE_METRICS,
  CHART_STYLE_TOKENS,
  chartPaletteOf,
  chartStyleOf,
} from "../../visualization/chart-palette.ts";
import {
  CHART_FRAME_HEARTBEAT_INTERVAL_MS,
  CHART_FRAME_MAX_HEIGHT_PX,
  CHART_FRAME_MIN_HEIGHT_PX,
  CHART_FRAME_STACKED_CLASS,
  CHART_QUERY_MAX_RETRIES,
} from "./chart-frame-protocol.ts";
import {
  createChartQueryRunner,
  planChartQueryRetry,
  reduceChartQueryState,
} from "./chart-frame-query-runner.ts";

export function buildShimScript(): string {
  return `
(function () {
  "use strict";

  var port = null;
  var buffered = [];
  var nextRequestId = 1;
  var pending = {};
  // Keyed by our own ids, not timer handles: a handle need not be a valid key.
  var nextRetryWaitId = 1;
  var retryWaits = {};
  var authorMounted = false;
  var dashboardContextCallbacks = [];
  var resolveReady;
  var ready = new Promise(function (resolve) { resolveReady = resolve; });

  // The palette and style set are resolved from the host's colour map, so they follow the
  // mode the frame was given; a theme change remounts the frame, so they never go stale.
  // A missing token keeps the previous values and logs once: the frame still runs, and the
  // bundled charts fall back to their own token reads.
  var colourWarned = false;
  function applyHostContext(context) {
    LW.theme = context.theme;
    try {
      var nextPalette = ${chartPaletteOf.toString()}({
        colors: context.colors || {},
        mode: context.theme,
        seriesTokens: ${JSON.stringify(CHART_SERIES_TOKENS)}
      });
      var nextStyle = ${chartStyleOf.toString()}({
        colors: context.colors || {},
        styleTokens: ${JSON.stringify(CHART_STYLE_TOKENS)},
        metrics: ${JSON.stringify(CHART_STYLE_METRICS)}
      });
      LW.palette = nextPalette;
      LW.chartStyle = nextStyle;
    } catch (error) {
      if (!colourWarned && typeof console !== "undefined") {
        colourWarned = true;
        console.warn("LangWatch: " + (error && error.message));
      }
    }
    if (typeof document === "undefined" || !document.documentElement) return;
    if (context.theme === "light" || context.theme === "dark") {
      document.documentElement.style.colorScheme = context.theme;
    }
    Object.keys(context.colors || {}).forEach(function (name) {
      document.documentElement.style.setProperty("--chakra-colors-" + name.split(".").join("-"), context.colors[name]);
    });
  }

  // Stacking only restyles the root: it never reaches the context feed useChartQuery re-runs on.
  function applyStacked(stacked) {
    if (typeof document === "undefined" || !document.documentElement) return;
    document.documentElement.classList.toggle(${JSON.stringify(CHART_FRAME_STACKED_CLASS)}, stacked === true);
  }

  // Only the frame knows a query waits behind a retry timer or code not yet loaded.
  function isIdle() {
    return authorMounted && Object.keys(pending).length === 0 && Object.keys(retryWaits).length === 0;
  }

  var lastProblem = null;
  function post(message) {
    if (port) { port.postMessage(message); } else { buffered.push(message); }
  }

  function stringify(value) {
    if (typeof value === "string") return value;
    try {
      var seen = [];
      return JSON.stringify(value, function (_key, v) {
        if (typeof v === "object" && v !== null) {
          if (seen.indexOf(v) !== -1) return "[circular]";
          seen.push(v);
        }
        if (typeof v === "function") return "[function]";
        if (typeof v === "undefined") return "[undefined]";
        return v;
      });
    } catch (_error) {
      return String(value);
    }
  }

  function messageOf(value) {
    if (value && typeof value === "object" && typeof value.message === "string") {
      return (value.name ? value.name + ": " : "") + value.message;
    }
    return stringify(value);
  }

  // ClickHouse sends a DateTime as "YYYY-MM-DD hh:mm:ss[.fff]" in UTC, with no zone mark.
  var CLICKHOUSE_DATE_TIME = /^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}(\\.\\d+)?$/;
  function parseTime(value) {
    if (value instanceof Date) return new Date(value.getTime());
    if (typeof value === "number") return new Date(value);
    var text = String(value);
    return new Date(CLICKHOUSE_DATE_TIME.test(text) ? text.replace(" ", "T") + "Z" : text);
  }
  // A label with no clock on it names a bucketed day. Queries that do not bind the reader's zone
  // cut their days at UTC midnight, so that day is read in UTC; a moment keeps the reader's clock.
  function namesOnlyADay(parts) {
    var day = parts.dateStyle || parts.weekday || parts.year || parts.month || parts.day;
    var clock = parts.timeStyle || parts.dayPeriod || parts.hour || parts.minute || parts.second;
    return Boolean(day && !clock);
  }
  function labelTimeZone(parts) {
    var context = LW.dashboardContext || {};
    if (!context.isTimezoneBound && namesOnlyADay(parts)) return "UTC";
    return context.timezone || "UTC";
  }
  function formatTime(value, options) {
    var date = parseTime(value);
    if (isNaN(date.getTime())) return String(value);
    var daily = LW.dashboardContext && LW.dashboardContext.granularitySeconds >= 86400;
    var parts = options || (daily
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    var withZone = Object.assign({ timeZone: labelTimeZone(parts) }, parts);
    try {
      return date.toLocaleString("en-US", withZone);
    } catch (_error) {
      return date.toLocaleString("en-US", Object.assign({}, parts, { timeZone: "UTC" }));
    }
  }

  // keep in sync with bridge/lwGlobalTypes.ts — every member below (plus
  // LW.useChartQuery, LW.useDashboardContext and LW.useParams, all added
  // after this object) needs a matching declared member with JSDoc there
  // for Monaco's autocomplete/hover in the author pane.
  var LW = {
    dashboardContext: undefined,
    params: undefined,
    theme: undefined,
    palette: undefined,
    chartStyle: undefined,
    parseTime: parseTime,
    formatTime: formatTime,
    query: function (name, params) {
      return ready.then(function () {
        return new Promise(function (resolve, reject) {
          if (typeof name !== "string" || !name) {
            reject({ code: "invalid_query_name", title: "Invalid query", message: "LW.query's first argument must be the query's name, a non-empty string." });
            return;
          }
          var requestId = nextRequestId++;
          pending[requestId] = { resolve: resolve, reject: reject };
          post({ type: "lw:query", requestId: requestId, queryName: name, params: params || {} });
        });
      });
    },
    setHeight: function (px) {
      var clamped = Math.max(${CHART_FRAME_MIN_HEIGHT_PX}, Math.min(${CHART_FRAME_MAX_HEIGHT_PX}, Number(px) || ${CHART_FRAME_MIN_HEIGHT_PX}));
      post({ type: "lw:set-height", px: clamped });
    },
    // Returns an unsubscribe function — useChartQuery/useDashboardContext
    // below rely on this to drop their listener on cleanup instead of
    // accumulating one per mount.
    onDashboardContextChange: function (callback) {
      var removed = false;
      ready.then(function () {
        if (!removed) dashboardContextCallbacks.push(callback);
      });
      return function () {
        removed = true;
        var index = dashboardContextCallbacks.indexOf(callback);
        if (index !== -1) dashboardContextCallbacks.splice(index, 1);
      };
    },
    error: function (err) {
      post({ type: "lw:error", source: "lw.error", message: messageOf(err) });
    },
    // Fire-and-forget. Allowlisted target keys only — the host resolves each
    // one to a real URL and drops anything it doesn't recognize; see
    // frameBridge.ts's "lw:navigate" case and useDashboardWidgetChartNavigate.
    navigate: function (target, params) {
      post({ type: "lw:navigate", target: String(target), params: params || {} });
    },
    // Fire-and-forget: the host drafts Langy about a clicked mark. It drops the ask
    // unless LW.dashboardContext.canAskLangy, and checks the subject itself.
    askLangy: function (subject) {
      post({ type: "lw:ask-langy", subject: subject || {} });
    },
    // Called on every render with what the widget draws; posted only when it changes, so the
    // host hears each state once. The host checks the shape itself.
    signal: function (state) {
      var problem = !!(state && state.problem === true);
      if (problem === lastProblem) return;
      lastProblem = problem;
      post({ type: "lw:signal", signal: { problem: problem } });
    }
  };
  window.LW = LW;

  function chartQueryErrorMessage(err) {
    if (err && typeof err === "object") {
      var title = typeof err.title === "string" ? err.title : null;
      var msg = typeof err.message === "string" ? err.message : null;
      if (title && msg) return title + ": " + msg;
      if (msg) return msg;
      if (title) return title;
    }
    return messageOf(err);
  }

  var createChartQueryRunner = ${createChartQueryRunner.toString()};
  var planChartQueryRetry = ${planChartQueryRetry.toString()};
  var reduceChartQueryState = ${reduceChartQueryState.toString()};

  // Wraps whatever LW.query rejects with (a {code,title,message} payload, or
  // anything else) into a real Error, carrying 'code'/'title' through as
  // extra properties when present — the hook's contract promises an Error
  // object, matching TanStack's own 'error' field, not a bare string.
  function toChartQueryError(err) {
    var wrapped = new Error(chartQueryErrorMessage(err));
    if (err && typeof err === "object") {
      if (typeof err.code === "string") wrapped.code = err.code;
      if (typeof err.title === "string") wrapped.title = err.title;
      if (err.retryable === true) wrapped.retryable = true;
    }
    return wrapped;
  }

  /**
   * The recommended way for widget code to fetch: wraps LW.query so authors
   * never hand-roll the promise/useEffect/useState dance, returning the same
   * shape/naming as TanStack Query's useQuery (data, isLoading, isFetching,
   * isError, error, status, refetch) — an LLM writing widget code already
   * knows this contract, which is the point. Footguns it closes that a naive
   * Promise.all/.then would not:
   *  - a rejection (undeclared param, SQL error, timeout) lands in 'error'
   *    as an Error, never as an uncaught rejection that would white-screen
   *    the frame;
   *  - a resolution arriving after the calling component unmounted (or after
   *    'name'/'params' changed again) is dropped, so there is no
   *    setState-on-unmounted race;
   *  - 'params' is compared by value (JSON), not identity, so an inline
   *    object literal in the widget's JSX does not cause a refetch loop.
   *  - a refetch that fails keeps the rows already on screen: 'data' and
   *    'status' stay as they were and the failure is reported apart, as
   *    'refetchError' / 'isRefetchError'. 'isError' means there is nothing
   *    to show, never that a refresh over a good chart failed;
   *  - a failure the host marks retryable (the query service was busy) is
   *    retried a few times with backoff and jitter before it counts;
   *  - 'completeness' is the server's report on what the rows are missing
   *    (empty buckets, absent fields, unpriced cost), null until known.
   * It also refetches on its own whenever the dashboard context (time
   * window, granularity) changes, via the same feed LW.onDashboardContextChange
   * exposes directly - a widget using this hook stays live without its
   * author ever touching that lower-level API. 'refetch' triggers the same
   * run manually.
   */
  LW.useChartQuery = function (name, params) {
    var React = window.React;
    var effectiveParams = params || {};
    var paramsKey = stringify(effectiveParams);
    var stateHook = React.useState({
      status: "pending",
      data: null,
      completeness: null,
      error: null,
      refetchError: null,
      isFetching: true
    });
    var state = stateHook[0];
    var setState = stateHook[1];
    var runRef = React.useRef(null);

    React.useEffect(function () {
      var runner = createChartQueryRunner({
        query: function () { return LW.query(name, effectiveParams); },
        emit: function (event) {
          setState(function (previous) {
            return reduceChartQueryState({ previous: previous, event: event });
          });
        },
        toError: toChartQueryError,
        planRetry: function (args) {
          return planChartQueryRetry({
            rejection: args.rejection,
            retriesUsed: args.retriesUsed,
            maxRetries: ${CHART_QUERY_MAX_RETRIES},
            random: Math.random
          });
        },
        setTimer: function (callback, delayMs) {
          var id = nextRetryWaitId++;
          retryWaits[id] = setTimeout(function () {
            delete retryWaits[id];
            callback();
          }, delayMs);
          return id;
        },
        clearTimer: function (id) {
          clearTimeout(retryWaits[id]);
          delete retryWaits[id];
        }
      });

      runRef.current = runner.run;
      // A genuine identity change (new name/params) starts over from
      // scratch rather than keeping the previous query's stale data/error.
      setState({
        status: "pending",
        data: null,
        completeness: null,
        error: null,
        refetchError: null,
        isFetching: true
      });
      runner.run();
      var unsubscribe = LW.onDashboardContextChange(runner.run);

      return function () {
        runner.cancel();
        unsubscribe();
      };
      // paramsKey stands in for effectiveParams: same dependency semantics,
      // compared by value instead of by (always-new) object identity.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [name, paramsKey]);

    return {
      data: state.data,
      completeness: state.completeness,
      isLoading: state.status === "pending" && state.isFetching,
      isFetching: state.isFetching,
      isError: state.status === "error",
      error: state.error,
      isRefetchError: state.refetchError !== null,
      refetchError: state.refetchError,
      status: state.status,
      refetch: function () {
        if (runRef.current) runRef.current();
      }
    };
  };

  /**
   * Live view of LW.dashboardContext — re-renders whenever the host pushes
   * an update (lw:dashboard-context-change).
   */
  LW.useDashboardContext = function () {
    var React = window.React;
    var stateHook = React.useState(LW.dashboardContext);
    var setState = stateHook[1];
    React.useEffect(function () {
      return LW.onDashboardContextChange(setState);
    }, []);
    return stateHook[0];
  };

  /**
   * Snapshot of LW.params — author-declared parameters and their values as
   * delivered on lw:init. Unlike useDashboardContext there is no params-change
   * message in the protocol, so params are fixed for the frame's lifetime and
   * this does NOT re-render on change; it returns the same defaults every call.
   */
  LW.useParams = function () {
    var React = window.React;
    var stateHook = React.useState(LW.params);
    return stateHook[0];
  };

  // Console + uncaught-error forwarding, installed before the author's code
  // ever runs so author-time failures are attributed.
  ["log", "info", "warn", "error"].forEach(function (level) {
    var original = console[level].bind(console);
    console[level] = function () {
      var parts = Array.prototype.slice.call(arguments).map(stringify);
      post({ type: "lw:log", level: level, source: "console", parts: parts });
      original.apply(null, arguments);
    };
  });
  window.addEventListener("error", function (event) {
    post({
      type: "lw:error",
      source: "error",
      message: (event.message || "uncaught error") +
        (event.filename ? " (" + event.filename + ":" + event.lineno + ")" : "")
    });
  });
  window.addEventListener("unhandledrejection", function (event) {
    post({ type: "lw:error", source: "unhandledrejection", message: messageOf(event.reason) });
  });

  function onPortMessage(event) {
    var data = event.data || {};
    if (data.type === "lw:query-result") {
      var entry = pending[data.requestId];
      if (entry) { delete pending[data.requestId]; entry.resolve(data.result); }
    } else if (data.type === "lw:query-error") {
      var failed = pending[data.requestId];
      if (failed) { delete pending[data.requestId]; failed.reject(data.error); }
    } else if (data.type === "lw:dashboard-context-change") {
      LW.dashboardContext = data.dashboardContext;
      applyHostContext(data.dashboardContext);
      dashboardContextCallbacks.forEach(function (callback) {
        try { callback(data.dashboardContext); } catch (callbackError) { LW.error(callbackError); }
      });
    } else if (data.type === "lw:stacked-change") {
      applyStacked(data.stacked);
    }
  }

  // The activation hook itself is generic — the shim knows nothing about
  // templates, React or Babel. the frame document defines window.__lwActivateAuthor
  // before this script runs; whatever runtime it wires up (today: the
  // author-runtime that compiles and mounts a React file) is what actually
  // runs the author's code.
  // The author runtime calls this once the widget's first effects ran, so its first queries are open.
  window.__lwAuthorMounted = function () { authorMounted = true; };

  function activateAuthor() {
    if (typeof window.__lwActivateAuthor === "function") {
      try {
        window.__lwActivateAuthor();
      } catch (activationError) {
        LW.error(activationError);
      }
    }
  }

  window.addEventListener("message", function (event) {
    var data = event.data || {};
    if (data.type !== "lw:init") return;
    // Only the parent frame that embeds us may initialise the frame: a
    // document opened at top level, or cross-embedded by another window,
    // could otherwise post its own source and run arbitrary code.
    if (window.parent === window || event.source !== window.parent) return;
    // The transferred port comes from the FIRST init only; later inits ignored.
    if (port || !event.ports || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = onPortMessage;
    LW.dashboardContext = data.dashboardContext;
    applyHostContext(data.dashboardContext);
    applyStacked(data.stacked);
    LW.params = data.params;
    LW.theme = data.dashboardContext.theme;
    // The widget source rides on init (the frame document carries none), where
    // the author runtime reads it below in activateAuthor().
    window.__LW_AUTHOR_SOURCE__ = typeof data.source === "string" ? data.source : "";
    buffered.forEach(function (message) { port.postMessage(message); });
    buffered = [];
    setInterval(function () {
      port.postMessage({ type: "lw:heartbeat", idle: isIdle() });
    }, ${CHART_FRAME_HEARTBEAT_INTERVAL_MS});
    resolveReady();
    activateAuthor();
  });
})();
`;
}
