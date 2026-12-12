/**
 * A stored board as the Dashboards API answers it: the key that made it decides access on the
 * server alone, so it never reaches the browser or another module.
 */
export function answeredBoard<Row extends { id: string; createdByApiKeyId?: string | null }>(
  row: Row,
): Omit<Row, "createdByApiKeyId"> {
  const { createdByApiKeyId: _madeBy, ...answered } = row;
  return answered;
}
