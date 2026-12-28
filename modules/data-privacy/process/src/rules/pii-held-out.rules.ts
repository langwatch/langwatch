import { isSensitiveAttributeKey } from "@langwatch/redaction";
import { isHeldOutIdentifierAttribute, isIdentifierAttributeName } from "@langwatch/redaction/pii";

/**
 * Whether an attribute is kept out of the check, as an identifier. With the policy unread nothing
 * masked secrets before, so one named as a secret is checked, whatever its value looks like.
 */
export function isHeldOut({
  key,
  value,
  isPolicyUnread,
}: {
  key: string;
  value: string;
  isPolicyUnread: boolean;
}): boolean {
  const isSecret = isSensitiveAttributeKey(key) && !isIdentifierAttributeName(key);
  return !(isPolicyUnread && isSecret) && isHeldOutIdentifierAttribute({ key, value });
}
