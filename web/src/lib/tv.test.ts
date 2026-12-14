import { describe, expect, it } from "vitest";
import { isNativeTv, tvNeighbor } from "./tv";

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });

describe("TV navigation", () => {
  const grid = [rect(0, 0, 160, 90), rect(180, 0, 160, 90), rect(0, 110, 160, 90), rect(180, 110, 160, 90)];

  it("follows the visible grid with the directional buttons", () => {
    expect(tvNeighbor(grid, 0, "ArrowRight")).toBe(1);
    expect(tvNeighbor(grid, 1, "ArrowDown")).toBe(3);
    expect(tvNeighbor(grid, 3, "ArrowLeft")).toBe(2);
    expect(tvNeighbor(grid, 2, "ArrowUp")).toBe(0);
    expect(tvNeighbor(grid, 1, "ArrowRight")).toBe(-1);
  });

  it("reaches the controls when there is no camera in the next row", () => {
    const items = [rect(70, 0, 70, 38), rect(150, 0, 70, 38), ...grid.slice(0, 3).map((r) => ({ ...r, top: r.top + 64, bottom: r.bottom + 64 }))];
    expect(tvNeighbor(items, 3, "ArrowUp")).toBe(1);
    expect(tvNeighbor(items, 3, "ArrowDown")).toBe(4);
    expect(tvNeighbor(items, -1, "ArrowDown")).toBe(0);
  });

  it("selects the native TV layout only for the Android TV build context", () => {
    expect(isNativeTv("Android SentinelaApp/1 SentinelaTV/1")).toBe(true);
    expect(isNativeTv("Android SentinelaApp/1")).toBe(false);
    expect(isNativeTv("Smart TV web browser")).toBe(false);
  });
});
