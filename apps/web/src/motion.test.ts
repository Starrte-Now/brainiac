import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";

import { BASE, LIST, PHONE, SPRING } from "./motion.ts";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

it("switches the shell and the CSS layout at the same width", () => {
  expect(css).toContain(`@media ${PHONE} {\n  .app {`);
  expect(css).toContain(`@media ${PHONE.replace("max-width:", "width >")} {`);
});

it("uses the same easing and duration in CSS, Motion and lists", () => {
  expect(css).toContain(`--ease: ${LIST.easing};`);
  expect(css).toContain(`--base: ${BASE.duration * 1000}ms;`);
  expect(LIST.duration).toBe(BASE.duration * 1000);
});

it("keeps the CSS press curve and the Motion spring paired", () => {
  const curve = css.match(/--spring: linear\(([^)]+)\)/)?.[1];
  const duration = css.match(/--spring-time: ([^;]+)/)?.[1];
  expect({ motion: SPRING, duration, samples: curve?.split(",").map(Number) }).toEqual({
    motion: { type: "spring", stiffness: 420, damping: 26, mass: 0.8 },
    duration: "650ms",
    samples: [
      0, 0.007, 0.251, 0.625, 0.938, 1.115, 1.164, 1.134, 1.073, 1.018, 0.985, 0.973, 0.976, 0.986, 0.996,
      1.002, 1.004, 1.004, 1.003, 1.001, 1, 1,
    ],
  });
});
