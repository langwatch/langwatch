/**
 * What a catalogue widget declares about asking Langy from its card (dashboards-v2 AC243 to
 * AC245): plain data, so the catalogue carries it and the browser draws it.
 */

/** A button under a widget's chart (AC243), drafting its own prompt about the widget. */
export interface WidgetButtonAction {
  readonly kind: "investigate" | "propose-fix";
  /** The button's words where "Investigate" or "Propose a fix" would read wrong. */
  readonly label?: string;
  /** "problem": only while the widget's code signals its problem (AC244); "always" otherwise. */
  readonly shown: "problem" | "always";
  /** With `{question}` and `{period}` to fill. */
  readonly prompt: string;
}

/** What a click on one of a widget's values drafts (AC245): a prompt per kind of value. */
export interface WidgetClickAction {
  readonly kind: "click";
  /** The kind of value the click names, as the widget's code sends it: "day", "model". */
  readonly on: string;
  /** Set when one kind has a prompt per raw value, as a field per field: the value it is for. */
  readonly value?: string;
  /** The placeholder the series under the pointer fills, as "outcome" in "{outcome} on {day}". */
  readonly series?: string;
  /** With `{question}`, `{period}`, `{<on>}` and `{<series>}` to fill. */
  readonly prompt: string;
}

/** What a catalogue widget declares about asking Langy from its card. */
export type WidgetAction = WidgetButtonAction | WidgetClickAction;
