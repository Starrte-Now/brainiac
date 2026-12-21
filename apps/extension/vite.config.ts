import { defineConfig } from "vite-plus";

export default defineConfig({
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
