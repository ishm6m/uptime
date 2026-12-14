import { describe, expect, it } from "vitest";
import { decrypt, encrypt, hashPassword, safeEqual, verifyPassword } from "@/lib/crypto";

describe("crypto", () => {
  it("round-trips and uses a fresh IV", () => {
    const a = encrypt("sk-secret");
    expect(a).toMatch(/^v1:/);
    expect(a).not.toContain("sk-secret");
    expect(encrypt("sk-secret")).not.toEqual(a);
    expect(decrypt(a)).toBe("sk-secret");
  });
  it("detects tampering", () => {
    const parts = encrypt("hello").split(":");
    parts[3] = Buffer.from("jello").toString("base64");
    expect(() => decrypt(parts.join(":"))).toThrow();
  });
  it("hashes passwords", async () => {
    const h = await hashPassword("correct horse");
    expect(await verifyPassword("correct horse", h)).toBe(true);
    expect(await verifyPassword("wrong", h)).toBe(false);
  });
  it("safeEqual", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "ab")).toBe(false);
  });
});
