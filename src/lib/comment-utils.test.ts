import { describe, it, expect } from "vitest";
import { formatRelativeTime, newIdempotencyKey } from "@/lib/comment-utils";

describe("newIdempotencyKey", () => {
  it("returns a unique UUID each time", () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
  });
});

describe("formatRelativeTime", () => {
  const now = new Date("2026-12-18T12:00:00Z");
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();

  it("says 'just now' for the last few seconds", () => {
    expect(formatRelativeTime(ago(10), now)).toBe("just now");
  });

  it("uses the largest fitting unit", () => {
    expect(formatRelativeTime(ago(5 * 60), now)).toMatch(/5 minutes ago/);
    expect(formatRelativeTime(ago(3 * 3600), now)).toMatch(/3 hours ago/);
    expect(formatRelativeTime(ago(24 * 3600), now)).toMatch(/yesterday|1 day ago/);
  });
});
