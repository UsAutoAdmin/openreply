import { prisma } from "@/lib/db/client";
import { generateTrackedLinkSlug } from "@/lib/tracking/server";

/**
 * Dynamic reveal for ZIP campaigns: the DM's primary link is not stored on the
 * campaign but fetched per commenter from an external API (the Partscout
 * dashboard's /api/instagram/pick-sheet), which turns a ZIP into a personalized
 * pick-sheet share URL.
 *
 * Contract with the API:
 * - 200 { status: "ok", shareUrl, partCount, totalWorth, yardName, yardCity }
 *   → DM the campaign's dmMessage with a tracked button to shareUrl, plus the
 *     campaign's static tracked links (e.g. the newsletter) as extra buttons.
 * - 200 { status: "no_yard", … } → DM noYardMessage with only the static links.
 * - anything else → throw, so BullMQ's existing retry/backoff (5/15/45 min)
 *   retries transient failures instead of DMing a broken promise.
 */

export interface DynamicLinkApiResult {
  status: "ok" | "no_yard";
  shareUrl?: string;
  partCount?: number;
  totalWorth?: number;
  yardName?: string;
  yardCity?: string;
  distanceMiles?: number | null;
}

/** Sheet generation scrapes a junkyard inventory; cold runs take minutes. */
const API_TIMEOUT_MS = 270_000;

export const DEFAULT_NO_YARD_MESSAGE =
  "hey {username}, I checked your ZIP but there's no partner junkyard close " +
  "enough to build you a pick sheet yet. I'm adding yards all the time — " +
  "meanwhile the Junkyard News link below has the best flips each week.";

/** Public comment reply after a successful ZIP pick-sheet DM. */
export const DEFAULT_ZIP_PUBLIC_REPLY_OK =
  'Just Dm\'d you the picksheet for your local {yardName}';

/** Public comment reply when no yard is near enough. */
export const DEFAULT_ZIP_PUBLIC_REPLY_NO_YARD =
  "Hey, sorry I couldn't find a junkyard near you with online inventory";

export async function fetchDynamicLink(
  apiUrl: string,
  input: { zip: string; igUsername: string; commentId?: string }
): Promise<DynamicLinkApiResult> {
  const secret = process.env.DYNAMIC_LINK_API_SECRET?.trim();
  if (!secret) {
    throw new Error("DYNAMIC_LINK_API_SECRET is not set");
  }

  const res = await fetch(apiUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Dynamic link API ${res.status}: ${body.slice(0, 300)}`);
  }

  const data = (await res.json()) as DynamicLinkApiResult;
  if (data?.status !== "ok" && data?.status !== "no_yard") {
    throw new Error(
      `Dynamic link API returned unexpected status: ${JSON.stringify(data).slice(0, 300)}`
    );
  }
  if (data.status === "ok" && !data.shareUrl) {
    throw new Error("Dynamic link API said ok but returned no shareUrl");
  }
  return data;
}

/**
 * Personalize the API's result fields into the DM copy. {username} is left
 * alone — the send path's renderMessage* helpers handle it as usual.
 */
export function renderZipFields(
  message: string,
  zip: string | null,
  result?: DynamicLinkApiResult
): string {
  const worth =
    result?.totalWorth != null
      ? `$${Math.round(result.totalWorth).toLocaleString("en-US")}`
      : "";
  return message
    .replace(/\{zip\}/gi, zip ?? "")
    .replace(/\{partcount\}/gi, result?.partCount != null ? String(result.partCount) : "")
    .replace(/\{totalworth\}/gi, worth)
    .replace(/\{yardname\}/gi, result?.yardName ?? "")
    .replace(/\{yardcity\}/gi, result?.yardCity ?? "")
    .replace(/[ \t]{2,}/g, " ");
}

type ZipTrackedLink = { slug: string; label: string | null; destinationUrl: string };

export interface ZipRevealAutomation {
  id: string;
  workspaceId: string;
  dmMessage: string;
  linkButtonLabel: string | null;
  noYardMessage: string | null;
  dynamicLinkApiUrl: string | null;
  trackedLinks: ZipTrackedLink[];
}

/** What the send paths need to deliver the reveal: copy, button title, links. */
export interface ZipReveal {
  dmMessage: string;
  linkButtonLabel: string | null;
  trackedLinks: ZipTrackedLink[];
  status: "ok" | "no_yard";
  zip: string | null;
  result?: DynamicLinkApiResult;
}

/**
 * A real TrackedLink row per pick sheet so /r/{slug} click analytics work for
 * dynamic URLs too. Deduped on destinationUrl: repeat button taps and 24h-window
 * re-requests reuse the row instead of littering the table.
 */
async function upsertDynamicTrackedLink(
  automation: ZipRevealAutomation,
  destinationUrl: string
): Promise<ZipTrackedLink> {
  const existing = await prisma.trackedLink.findFirst({
    where: { automationId: automation.id, destinationUrl },
    select: { slug: true, label: true, destinationUrl: true },
  });
  if (existing) return existing;

  return prisma.trackedLink.create({
    data: {
      workspaceId: automation.workspaceId,
      automationId: automation.id,
      slug: generateTrackedLinkSlug(),
      label: "Pick sheet",
      destinationUrl,
    },
    select: { slug: true, label: true, destinationUrl: true },
  });
}

/**
 * Resolve what a ZIP campaign's reveal should say and link to for one
 * commenter. `zip` may be null when it could not be recovered (e.g. a postback
 * from a user whose original comment log is gone) — that case gets the no-yard
 * fallback rather than a failure, so the person still hears back.
 *
 * The no-yard/fallback reveal deliberately nulls linkButtonLabel: that label
 * names the pick-sheet button, and without a pick sheet the first button is a
 * static link that must keep its own stored label.
 */
export async function resolveZipReveal(
  automation: ZipRevealAutomation,
  zip: string | null,
  requester: { igUsername: string | null; commentId?: string }
): Promise<ZipReveal> {
  const noYardReveal = (result?: DynamicLinkApiResult): ZipReveal => ({
    dmMessage: renderZipFields(
      automation.noYardMessage?.trim() || DEFAULT_NO_YARD_MESSAGE,
      zip,
      result
    ),
    linkButtonLabel: null,
    trackedLinks: automation.trackedLinks,
    status: "no_yard",
    zip,
    result,
  });

  if (!zip || !automation.dynamicLinkApiUrl) {
    return noYardReveal();
  }

  const result = await fetchDynamicLink(automation.dynamicLinkApiUrl, {
    zip,
    // The API only uses this for the sheet's recipient label and logging, so
    // the IGSID is an acceptable stand-in when the username never arrived.
    igUsername: requester.igUsername?.trim() || "instagram-user",
    commentId: requester.commentId,
  });

  if (result.status === "no_yard") {
    return noYardReveal(result);
  }

  const dynamicLink = await upsertDynamicTrackedLink(automation, result.shareUrl!);
  return {
    dmMessage: renderZipFields(automation.dmMessage, zip, result),
    linkButtonLabel: automation.linkButtonLabel || "Open my pick sheet",
    trackedLinks: [dynamicLink, ...automation.trackedLinks],
    status: "ok",
    zip,
    result,
  };
}

/** Build the public comment reply for a ZIP reveal (after the DM is sent). */
export function renderZipPublicReply(
  reveal: ZipReveal,
  publicReplyMessages: string[]
): string {
  if (reveal.status === "no_yard") {
    return renderZipFields(DEFAULT_ZIP_PUBLIC_REPLY_NO_YARD, reveal.zip, reveal.result);
  }
  const custom = publicReplyMessages.map((m) => m.trim()).find(Boolean);
  return renderZipFields(
    custom || DEFAULT_ZIP_PUBLIC_REPLY_OK,
    reveal.zip,
    reveal.result
  );
}
