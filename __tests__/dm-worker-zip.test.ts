/**
 * ZIP campaign integration through the DM worker: matching on a commented ZIP,
 * resolving the dynamic reveal before sending, recovering the ZIP on the
 * follow-gate postback, and failing loudly (for BullMQ retries) when the
 * resolver throws. The resolver's own behavior is covered in zip-reveal.test.ts;
 * here it is mocked to test the seam.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockPrisma,
  mockSendPrivateReply,
  mockSendPrivateReplyWithLinkButton,
  mockSendDirectMessageWithLinkButton,
  mockDecryptToken,
  mockReserveDMSlot,
  mockReserveWorkspaceDMSend,
  mockReleaseWorkspaceDMReservation,
  mockResolveZipReveal,
} = vi.hoisted(() => ({
  mockPrisma: {
    automation: { findMany: vi.fn(), findFirst: vi.fn() },
    dmLog: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    instagramAccount: { findUnique: vi.fn() },
    operationalEvent: { create: vi.fn() },
  },
  mockSendPrivateReply: vi.fn(),
  mockSendPrivateReplyWithLinkButton: vi.fn(),
  mockSendDirectMessageWithLinkButton: vi.fn(),
  mockDecryptToken: vi.fn(),
  mockReserveDMSlot: vi.fn(),
  mockReserveWorkspaceDMSend: vi.fn(),
  mockReleaseWorkspaceDMReservation: vi.fn(),
  mockResolveZipReveal: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/meta/client", () => ({
  sendPrivateReply: mockSendPrivateReply,
  sendPrivateReplyWithLinkButton: mockSendPrivateReplyWithLinkButton,
  sendPrivateReplyWithButton: vi.fn(),
  getUserFollowStatus: vi.fn().mockResolvedValue(true),
  sendDirectMessageWithButton: vi.fn(),
  sendDirectMessage: vi.fn(),
  sendDirectMessageWithLinkButton: mockSendDirectMessageWithLinkButton,
  sendCommentReply: vi.fn(),
  MetaApiError: class MetaApiError extends Error {},
  TokenExpiredError: class TokenExpiredError extends Error {},
  RateLimitError: class RateLimitError extends Error {},
}));

vi.mock("@/lib/meta/oauth", () => ({ decryptToken: mockDecryptToken }));
vi.mock("@/lib/utils/rate-limiter", () => ({ reserveDMSlot: mockReserveDMSlot }));
vi.mock("@/lib/billing/usage", () => ({
  reserveWorkspaceDMSend: mockReserveWorkspaceDMSend,
  releaseWorkspaceDMReservation: mockReleaseWorkspaceDMReservation,
}));
vi.mock("@/lib/ops/worker-health", () => ({ recordWorkerAlert: vi.fn() }));
vi.mock("@/lib/queue/client", () => ({
  getDMQueue: () => ({ add: vi.fn() }),
  getRedisConnection: vi.fn(),
  POSTBACK_JOB_NAME: "process-postback",
  FOLLOWUP_JOB_NAME: "process-followup",
  MESSAGE_JOB_NAME: "process-message",
}));
vi.mock("@/lib/queue/zip-reveal", () => ({
  resolveZipReveal: mockResolveZipReveal,
  renderZipPublicReply: vi.fn((reveal: { status: string; result?: { yardName?: string } }) =>
    reveal.status === "no_yard"
      ? "Hey, sorry I couldn't find a junkyard near you with online inventory"
      : `Just Dm'd you the picksheet for your local ${reveal.result?.yardName ?? ""}`
  ),
}));

vi.mock("bullmq", () => {
  function MockWorker(_name: string, processor: unknown) {
    (global as Record<string, unknown>).__dmWorkerProcessor = processor;
    return { on: vi.fn(), close: vi.fn() };
  }
  return { Worker: MockWorker };
});

import { createDMWorker } from "../lib/queue/dm-worker";

const newsletterLink = {
  slug: "news1",
  label: "Junkyard News",
  destinationUrl: "https://news.example.com",
};

const zipAutomation = {
  id: "auto_zip",
  workspaceId: "workspace_123",
  instagramAccountId: "ig_account_row_1",
  postId: "media_101",
  keywords: [],
  dmMessage: "hey {username}, {partCount} parts at {yardName}",
  isActive: true,
  wholeWordMatch: true,
  matchAnyPost: false,
  matchAnyWord: false,
  zipMatch: true,
  dynamicLinkApiUrl: "https://dash.example.com/api/instagram/pick-sheet",
  noYardMessage: null,
  openingDmEnabled: false,
  openingDmMessage: null,
  openingDmButtonLabel: null,
  linkButtonLabel: "Open my pick sheet",
  requireFollow: false,
  followUpEnabled: false,
  followUpMessage: null,
  publicReplyEnabled: false,
  publicReplyMessage: null,
  publicReplyMessages: [],
  instagramAccount: {
    id: "ig_account_row_1",
    instagramId: "ig_456",
    accessToken: "encrypted_token_abc",
  },
  workspace: { id: "workspace_123" },
  trackedLinks: [newsletterLink],
};

const resolvedOkReveal = {
  dmMessage: "hey {username}, 42 parts at Pull-A-Part",
  linkButtonLabel: "Open my pick sheet",
  trackedLinks: [
    { slug: "dyn1", label: "Pick sheet", destinationUrl: "https://share.example/tok" },
    newsletterLink,
  ],
  status: "ok" as const,
  zip: "30301",
  result: {
    status: "ok" as const,
    shareUrl: "https://share.example/tok",
    partCount: 42,
    yardName: "Pull-A-Part",
    yardCity: "Atlanta",
  },
};

function getProcessor() {
  createDMWorker();
  return (global as Record<string, unknown>).__dmWorkerProcessor as (job: {
    name?: string;
    data: Record<string, unknown>;
    id: string;
    attemptsMade: number;
  }) => Promise<void>;
}

const zipCommentJob = {
  data: {
    instagramAccountId: "ig_456",
    commentId: "comment_555",
    commentText: "30301 please!",
    commenterId: "commenter_999",
    commenterName: "gearhead",
    mediaId: "media_101",
  },
  id: "job_zip_1",
  attemptsMade: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_URL = "https://openreply.example.com";

  mockPrisma.automation.findMany.mockResolvedValue([zipAutomation]);
  mockPrisma.automation.findFirst.mockResolvedValue(null);
  mockPrisma.dmLog.findUnique.mockResolvedValue(null);
  mockPrisma.dmLog.create.mockResolvedValue({});
  mockPrisma.dmLog.findFirst.mockResolvedValue(null);
  mockPrisma.dmLog.upsert.mockResolvedValue({});
  mockPrisma.dmLog.update.mockResolvedValue({});
  mockPrisma.operationalEvent.create.mockResolvedValue({});
  mockDecryptToken.mockReturnValue("decrypted_token");
  mockReserveWorkspaceDMSend.mockResolvedValue({
    allowed: true,
    reserved: true,
    remaining: 100,
    limit: 2000,
    periodStart: new Date("2026-08-01T00:00:00.000Z"),
  });
  mockReserveDMSlot.mockResolvedValue({
    allowed: true,
    shouldRequeue: false,
    requeueDelayMs: 0,
    shouldSkip: false,
    reserved: true,
  });
  mockReleaseWorkspaceDMReservation.mockResolvedValue({ count: 1 });
  mockSendPrivateReplyWithLinkButton.mockResolvedValue({ message_id: "m1" });
  mockSendDirectMessageWithLinkButton.mockResolvedValue({ message_id: "m2" });
  mockResolveZipReveal.mockResolvedValue(resolvedOkReveal);
});

describe("ZIP campaign — comment path", () => {
  it("matches on the ZIP, resolves the reveal, and sends dynamic + static buttons", async () => {
    const processor = getProcessor();
    await processor(zipCommentJob);

    expect(mockResolveZipReveal).toHaveBeenCalledWith(
      zipAutomation,
      "30301",
      { igUsername: "gearhead", commentId: "comment_555" }
    );
    expect(mockSendPrivateReplyWithLinkButton).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "comment_555",
      "hey gearhead, 42 parts at Pull-A-Part",
      [
        {
          title: "Open my pick sheet",
          url: "https://openreply.example.com/r/dyn1",
        },
        {
          title: "Junkyard News",
          url: "https://openreply.example.com/r/news1",
        },
      ]
    );
    // The ZIP is persisted as the matched keyword so the postback path can
    // recover it after a follow gate.
    expect(mockPrisma.dmLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ matchedKeyword: "30301" }),
    });
  });

  it("ignores comments without a ZIP", async () => {
    const processor = getProcessor();
    await processor({
      ...zipCommentJob,
      data: { ...zipCommentJob.data, commentText: "so cool!" },
    });

    expect(mockResolveZipReveal).not.toHaveBeenCalled();
    expect(mockSendPrivateReplyWithLinkButton).not.toHaveBeenCalled();
    expect(mockPrisma.dmLog.create).not.toHaveBeenCalled();
  });

  it("marks the log FAILED and rethrows when the resolver fails, so BullMQ retries", async () => {
    mockResolveZipReveal.mockRejectedValue(new Error("Dynamic link API 502: extract failed"));
    const processor = getProcessor();

    await expect(processor(zipCommentJob)).rejects.toThrow(/502/);

    expect(mockSendPrivateReplyWithLinkButton).not.toHaveBeenCalled();
    expect(mockReleaseWorkspaceDMReservation).toHaveBeenCalled();
    expect(mockPrisma.dmLog.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      })
    );
  });
});

describe("ZIP campaign — postback path (follow gate)", () => {
  it("recovers the ZIP from the DmLog and sends the resolved reveal", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue(zipAutomation);
    // First findFirst: the ZIP recovery lookup; second: the commenterName lookup.
    mockPrisma.dmLog.findFirst.mockResolvedValue({
      commenterName: "gearhead",
      matchedKeyword: "30301",
      commentText: "30301 please!",
    });

    const processor = getProcessor();
    await processor({
      name: "process-postback",
      data: {
        instagramAccountId: "ig_456",
        userId: "commenter_999",
        payload: "followcheck:auto_zip",
      },
      id: "postback_1",
      attemptsMade: 0,
    });

    expect(mockResolveZipReveal).toHaveBeenCalledWith(zipAutomation, "30301", {
      igUsername: "gearhead",
    });
    expect(mockSendDirectMessageWithLinkButton).toHaveBeenCalledWith(
      "decrypted_token",
      "ig_456",
      "commenter_999",
      "hey gearhead, 42 parts at Pull-A-Part",
      expect.arrayContaining([
        expect.objectContaining({ title: "Open my pick sheet" }),
      ])
    );
  });
});
