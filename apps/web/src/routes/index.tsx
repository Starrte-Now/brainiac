import { createFileRoute } from "@tanstack/react-router";

import { Overview } from "../components/Overview.tsx";

export const Route = createFileRoute("/")({
  validateSearch: ({ note, view }): { note?: string; view?: "timeline" | "folders" } => ({
    ...(typeof note === "string" && { note }),
    ...((view === "timeline" || view === "folders") && { view }),
  }),
  component: Overview,
});
