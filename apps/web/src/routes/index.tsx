import { createFileRoute } from "@tanstack/react-router";

import { Overview } from "../components/Overview.tsx";

export const Route = createFileRoute("/")({
  validateSearch: (search): { note?: string } =>
    typeof search["note"] === "string" ? { note: search["note"] } : {},
  component: Overview,
});
