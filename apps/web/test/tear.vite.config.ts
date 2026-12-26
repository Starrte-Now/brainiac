import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** The app's own build without its server parts, for one component in a page of its own (shell.tear.tsx). */
export default defineConfig({ plugins: [tailwindcss(), react()] });
