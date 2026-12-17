/**
 * A stored board as the Dashboards API answers it: which key made it never reaches the browser
 * or another module; `madeByKey` says only that one did, which the scope rules read.
 */
export function answeredBoard<Row extends { id: string; createdByApiKeyId?: string | null }>(
  row: Row,
): Omit<Row, "createdByApiKeyId"> {
  const { createdByApiKeyId: _madeBy, ...answered } = row;
  return answered;
}
