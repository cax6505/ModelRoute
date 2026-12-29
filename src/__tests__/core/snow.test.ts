import { describe, expect, it } from "vitest";
import { brush, crossing } from "@/lib/snow";

describe("brushing settled snow", () => {
  it("covers only the part of a move inside the snow", () => {
    expect(crossing({ x: 0, y: 0 }, { x: 100, y: 100 }, 40, 60)).toEqual([40, 60]);
    expect(crossing({ x: 100, y: 100 }, { x: 0, y: 0 }, 40, 60)).toEqual([60, 40]);
    expect(crossing({ x: 10, y: 50 }, { x: 90, y: 50 }, 40, 60)).toEqual([10, 90]);
  });

  it("ignores a move that never reaches the snow", () => {
    expect(crossing({ x: 0, y: 0 }, { x: 100, y: 30 }, 40, 60)).toBeNull();
    expect(crossing({ x: 0, y: 70 }, { x: 100, y: 70 }, 40, 60)).toBeNull();
  });

  it("clears the stretch either way round and leaves the rest", () => {
    const right = new Float32Array(51).fill(1);
    const left = new Float32Array(51).fill(1);
    expect(brush(right, 160, 240)).toBeGreaterThan(80);
    brush(left, 240, 160);
    expect(right).toEqual(left);
    expect(right[25]).toBe(0);
    expect(right[0]).toBe(1);
    expect(right[50]).toBe(1);
  });

  it("never puts snow back", () => {
    const cover = new Float32Array(51).fill(0);
    expect(brush(cover, 0, 8)).toBe(0);
    expect(Math.max(...cover)).toBe(0);
  });
});
