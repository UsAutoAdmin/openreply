import { describe, it, expect } from "vitest";
import { extractUsZip, matchZip } from "@/lib/utils/zip-matcher";

describe("extractUsZip", () => {
  it("finds a ZIP in real comment shapes", () => {
    expect(extractUsZip("90210")).toBe("90210");
    expect(extractUsZip("zip is 30301")).toBe("30301");
    expect(extractUsZip("07030 please!!")).toBe("07030");
    expect(extractUsZip("90210 🙏🙏")).toBe("90210");
  });

  it("keeps the 5-digit part of a ZIP+4", () => {
    expect(extractUsZip("90210-1234")).toBe("90210");
  });

  it("refuses to slice a ZIP out of longer digit runs", () => {
    expect(extractUsZip("call me 8005551234")).toBeNull();
    expect(extractUsZip("123456")).toBeNull();
  });

  it("returns null when there is no ZIP", () => {
    expect(extractUsZip("love this")).toBeNull();
    expect(extractUsZip("")).toBeNull();
    expect(extractUsZip("1234")).toBeNull();
  });
});

describe("matchZip", () => {
  it("matches and carries the ZIP as the matched keyword", () => {
    expect(matchZip("here you go: 60614")).toEqual({
      matched: true,
      matchedKeyword: "60614",
    });
  });

  it("does not match ZIP-less comments", () => {
    expect(matchZip("first!")).toEqual({ matched: false, matchedKeyword: null });
  });
});
