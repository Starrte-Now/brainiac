import { createFileRoute } from "@tanstack/react-router";

import { RecentlyDeleted } from "../components/RecentlyDeleted.tsx";

export const Route = createFileRoute("/deleted")({
  component: RecentlyDeleted,
});
