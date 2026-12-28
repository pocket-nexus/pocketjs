import { expect, test } from "bun:test";
import { clock, distance, label, tenths } from "../ui/cruise.ts";

test("navigation units switch at a rounded kilometre", () => {
  expect(distance(0)).toBe("0 m");
  expect(distance(990)).toBe("990 m");
  expect(distance(1000)).toBe("1.0 km");
  expect(distance(14780)).toBe("14.8 km");
  expect(tenths(2370)).toBe("237.0");
});

test("clock uses simulated minutes and wraps after midnight", () => {
  expect(clock(0)).toBe("09:41");
  expect(clock(14 * 60 + 19)).toBe("00:00");
  expect(clock(24 * 60)).toBe("09:41");
});

test("street labels preserve the local script or the English road suffix", () => {
  expect(label("滨海大道辅路", 15)).toBe("滨海大道辅路");
  expect(label("東大路通", 15)).toBe("東大路通");
  expect(label("A very long waterfront access Rd", 15)).toEndWith("… Rd");
  expect(label("深圳湾体育中心", 10)).toBe("深圳湾体…");
});
