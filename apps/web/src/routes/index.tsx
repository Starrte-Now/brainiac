import { createFileRoute } from "@tanstack/react-router";

import { Overview } from "../components/Overview.tsx";
import { Shell } from "../components/Shell.tsx";

export const Route = createFileRoute("/")({
  validateSearch: (search): { note?: string } =>
    typeof search["note"] === "string" ? { note: search["note"] } : {},
  component: function Data() {
    const { note } = Route.useSearch();
    return (
      <Shell {...(note !== undefined && { noteId: note })}>
        <Overview />
      </Shell>
    );
  },
});
