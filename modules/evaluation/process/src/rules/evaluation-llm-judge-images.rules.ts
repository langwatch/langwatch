/**
 * Which text is one image, as langevals detects it (`langevals_core/image_support.py`). The
 * TypeScript judge reads text only, so a run judging an image stays on langevals (ADR-238).
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
const IMAGE_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".svg",
  ".tiff",
] as const;

const MARKDOWN_IMAGE = /^!\[[^\]]*\]\((.+)\)$/s;

function isImageAddress(value: string): boolean {
  if (value.startsWith("data:image/")) return true;
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return false;
  // Python's urlparse takes the last segment's `;` parameters off the path.
  const path = new URL(value).pathname.toLowerCase().replace(/;[^/]*$/, "");
  return IMAGE_EXTENSIONS.some((extension) => path.endsWith(extension));
}

/** Whether the whole text is one image: a data URI, an image URL or a markdown image. */
export function isImageReference(text: string): boolean {
  const trimmed = text.trim();
  if (isImageAddress(trimmed)) return true;
  const address = MARKDOWN_IMAGE.exec(trimmed)?.[1]?.trim();
  return address !== undefined && isImageAddress(address);
}
