import type { KeywordMatchResult } from "./keyword-matcher";

/**
 * ZIP matcher — the trigger for ZIP campaigns ("comment your ZIP code and
 * I'll…"). Instead of a fixed keyword, any US 5-digit ZIP in the comment is a
 * match, and the ZIP itself becomes the matched keyword so it flows into
 * DmLog.matchedKeyword — which is how the follow-gate postback path recovers
 * it later without new plumbing.
 */

/**
 * A 5-digit US ZIP out of arbitrary comment text, or null.
 *
 * Comments are messy ("90210!!", "zip is 30301", "07030 please") so this scans
 * rather than matches the whole string. ZIP+4 keeps its first five digits.
 * Longer digit runs (phone numbers) are skipped rather than sliced, since five
 * digits out of a phone number would silently serve the wrong place.
 */
export function extractUsZip(text: string): string | null {
  const match = text.match(/(?<!\d)(\d{5})(?:-\d{4})?(?!\d)/);
  return match ? match[1] : null;
}

/** Match a comment for a ZIP campaign; same result shape as matchKeywords. */
export function matchZip(commentText: string): KeywordMatchResult {
  const zip = extractUsZip(commentText ?? "");
  return zip
    ? { matched: true, matchedKeyword: zip }
    : { matched: false, matchedKeyword: null };
}
