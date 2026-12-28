import { describe, expect, it } from "vitest";
import { pageOf } from "@/app/ui";

describe("pageOf", () => {
  it("clamps the requested page into range", () => {
    expect(pageOf(undefined, 5)).toBe(1);
    expect(pageOf("3", 5)).toBe(3);
    expect(pageOf("99", 5)).toBe(5);
    expect(pageOf("-2", 5)).toBe(1);
    expect(pageOf("abc", 5)).toBe(1);
    expect(pageOf("2.7", 5)).toBe(2);
    expect(pageOf("4", 0)).toBe(1);
  });
});
