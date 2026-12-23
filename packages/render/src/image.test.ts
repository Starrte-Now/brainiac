import { expect, it } from "vite-plus/test";

import { photoSize } from "./image.tsx";

it.each([
  [413, 531, "35 × 45 mm", true],
  [591, 828, "50 × 70 mm", true],
  [391, 566, "33 × 48 mm", true],
  [603, 603, "2 × 2 in", true],
  [207, 266, "35 × 45 mm", false],
])("a %d by %d picture is a %s photo", (width, height, name, prints) => {
  expect(photoSize(width, height)).toEqual({ name, prints });
});

it("doesn't call a print sheet or a phone's photo a passport photo", () => {
  expect(photoSize(1794, 1206)).toBeUndefined();
  expect(photoSize(4032, 3024)).toBeUndefined();
});
