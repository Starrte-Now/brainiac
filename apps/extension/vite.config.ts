import "vite-plus/test/config";
import { defineConfig } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";

export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: "node", exclude: ["src/**/*.browser.test.ts", "**/node_modules/**"] } },
      {
        extends: true,
        test: {
          name: "browser",
          include: ["src/**/*.browser.test.ts"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            screenshotFailures: false,
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    minify: false,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: { popup: "popup.html", options: "options.html", background: "src/background.ts" },
      output: { entryFileNames: "[name].js", chunkFileNames: "[name].js", assetFileNames: "[name][extname]" },
    },
  },
});
