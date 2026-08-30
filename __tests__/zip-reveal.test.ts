import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    trackedLink: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
  },
}));

vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));

import {
  fetchDynamicLink,
  renderZipFields,
  renderZipPublicReply,
  resolveZipReveal,
  DEFAULT_NO_YARD_MESSAGE,
  DEFAULT_ZIP_PUBLIC_REPLY_OK,
  DEFAULT_ZIP_PUBLIC_REPLY_NO_YARD,
} from "@/lib/queue/zip-reveal";

const automation = {
  id: "auto_zip",
  workspaceId: "ws_1",
  dmMessage:
    "hey {username}! {partCount} parts worth {totalWorth} at {yardName} for ZIP {zip}",
  linkButtonLabel: "Open my pick sheet",
  noYardMessage: null,
  dynamicLinkApiUrl: "https://dash.example.com/api/instagram/pick-sheet",
  trackedLinks: [
    { slug: "news1", label: "Junkyard News", destinationUrl: "https://news.example.com" },
  ],
};

const okApiResult = {
  status: "ok" as const,
  shareUrl: "https://www.partscout.app/pick-sheet/shared/tok123",
  partCount: 42,
  totalWorth: 4820.4,
  yardName: "Pull-A-Part",
  yardCity: "Atlanta",
};

function mockFetchResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

describe("renderZipFields", () => {
  it("fills every placeholder and formats the worth as dollars", () => {
    const out = renderZipFields(automation.dmMessage, "30301", okApiResult);
    expect(out).toBe(
      "hey {username}! 42 parts worth $4,820 at Pull-A-Part for ZIP 30301"
    );
  });

  it("blanks missing fields instead of leaving tokens behind", () => {
    const out = renderZipFields("worth {totalWorth} at {yardName}", null);
    expect(out).not.toContain("{");
  });
});

describe("fetchDynamicLink", () => {
  beforeEach(() => {
    process.env.DYNAMIC_LINK_API_SECRET = "test-secret";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("POSTs the zip with the bearer secret and returns the ok payload", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockFetchResponse(200, okApiResult));
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchDynamicLink(automation.dynamicLinkApiUrl!, {
      zip: "30301",
      igUsername: "gearhead",
      commentId: "c1",
    });

    expect(result.shareUrl).toBe(okApiResult.shareUrl);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(automation.dynamicLinkApiUrl);
    expect(init.headers.authorization).toBe("Bearer test-secret");
    expect(JSON.parse(init.body)).toEqual({
      zip: "30301",
      igUsername: "gearhead",
      commentId: "c1",
    });
  });

  it("throws on a non-2xx response so BullMQ retries", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(mockFetchResponse(502, { status: "error", message: "extract failed" }))
    );
    await expect(
      fetchDynamicLink(automation.dynamicLinkApiUrl!, { zip: "30301", igUsername: "x" })
    ).rejects.toThrow(/502/);
  });

  it("throws when the secret is missing instead of calling unauthenticated", async () => {
    delete process.env.DYNAMIC_LINK_API_SECRET;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      fetchDynamicLink(automation.dynamicLinkApiUrl!, { zip: "30301", igUsername: "x" })
    ).rejects.toThrow(/DYNAMIC_LINK_API_SECRET/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("resolveZipReveal", () => {
  beforeEach(() => {
    process.env.DYNAMIC_LINK_API_SECRET = "test-secret";
    mockPrisma.trackedLink.findFirst.mockReset();
    mockPrisma.trackedLink.create.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ok: creates a tracked link and puts it before the static links", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockFetchResponse(200, okApiResult)));
    mockPrisma.trackedLink.findFirst.mockResolvedValue(null);
    mockPrisma.trackedLink.create.mockResolvedValue({
      slug: "dyn1",
      label: "Pick sheet",
      destinationUrl: okApiResult.shareUrl,
    });

    const reveal = await resolveZipReveal(automation, "30301", {
      igUsername: "gearhead",
      commentId: "c1",
    });

    expect(reveal.trackedLinks.map((l) => l.slug)).toEqual(["dyn1", "news1"]);
    expect(reveal.linkButtonLabel).toBe("Open my pick sheet");
    expect(reveal.dmMessage).toContain("42 parts worth $4,820");
    expect(reveal.status).toBe("ok");
    expect(reveal.result?.yardName).toBe("Pull-A-Part");
    expect(mockPrisma.trackedLink.create).toHaveBeenCalledOnce();
  });

  it("ok: reuses an existing tracked link for the same share URL", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockFetchResponse(200, okApiResult)));
    mockPrisma.trackedLink.findFirst.mockResolvedValue({
      slug: "dyn-old",
      label: "Pick sheet",
      destinationUrl: okApiResult.shareUrl,
    });

    const reveal = await resolveZipReveal(automation, "30301", { igUsername: "gearhead" });

    expect(reveal.trackedLinks[0].slug).toBe("dyn-old");
    expect(mockPrisma.trackedLink.create).not.toHaveBeenCalled();
  });

  it("no_yard: falls back to the no-yard copy with only static links and no primary label", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        mockFetchResponse(200, { status: "no_yard", distanceMiles: 84.2 })
      )
    );

    const reveal = await resolveZipReveal(automation, "59901", { igUsername: "gearhead" });

    expect(reveal.trackedLinks).toEqual(automation.trackedLinks);
    expect(reveal.linkButtonLabel).toBeNull();
    expect(reveal.status).toBe("no_yard");
    expect(reveal.dmMessage).toBe(
      DEFAULT_NO_YARD_MESSAGE.replace(/\{zip\}/gi, "59901")
    );
    expect(mockPrisma.trackedLink.create).not.toHaveBeenCalled();
  });

  it("missing zip: never calls the API, sends the fallback", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const reveal = await resolveZipReveal(automation, null, { igUsername: "gearhead" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(reveal.trackedLinks).toEqual(automation.trackedLinks);
    expect(reveal.linkButtonLabel).toBeNull();
  });

  it("uses the campaign's own no-yard copy when set", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(mockFetchResponse(200, { status: "no_yard" }))
    );
    const reveal = await resolveZipReveal(
      { ...automation, noYardMessage: "sorry {username}, nothing near {zip} yet" },
      "59901",
      { igUsername: "gearhead" }
    );
    expect(reveal.dmMessage).toBe("sorry {username}, nothing near 59901 yet");
  });
});

describe("renderZipPublicReply", () => {
  it("names the yard on ok", () => {
    const text = renderZipPublicReply(
      {
        dmMessage: "x",
        linkButtonLabel: "Open",
        trackedLinks: [],
        status: "ok",
        zip: "30301",
        result: okApiResult,
      },
      []
    );
    expect(text).toBe(
      DEFAULT_ZIP_PUBLIC_REPLY_OK.replace("{yardName}", "Pull-A-Part")
    );
  });

  it("uses the no-yard public copy", () => {
    const text = renderZipPublicReply(
      {
        dmMessage: "x",
        linkButtonLabel: null,
        trackedLinks: [],
        status: "no_yard",
        zip: "59901",
      },
      ["custom ok {yardName}"]
    );
    expect(text).toBe(DEFAULT_ZIP_PUBLIC_REPLY_NO_YARD);
  });
});
