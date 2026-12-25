import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { playwright } from "vite-plus/test/browser-playwright";
import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [
    tailwindcss(),
    tanstackStart({ spa: { enabled: true, prerender: { outputPath: "/index.html" } } }),
    react(),
  ],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.{ts,tsx}"],
          exclude: ["src/**/*.browser.test.{ts,tsx}"],
        },
      },
      {
        extends: true,
        // Found only once a test is running, it would reload the page under every test.
        optimizeDeps: {
          include: [
            "@ui-sdk/react/alert-dialog",
            "@ui-sdk/react/checkbox",
            "@ui-sdk/react/command",
            "@ui-sdk/react/dialog",
            "@ui-sdk/react/drawer",
            "@ui-sdk/react/hover-card",
            "@ui-sdk/react/menu",
            "@ui-sdk/react/select",
            "@ui-sdk/react/switch",
            "@ui-sdk/react/toast",
            "@ui-sdk/react/tooltip",
          ],
        },
        test: {
          name: "browser",
          include: ["src/**/*.browser.test.{ts,tsx}"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
            screenshotFailures: false,
          },
        },
      },
    ],
  },
});
