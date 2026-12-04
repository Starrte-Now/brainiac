import { createFileRoute } from "@tanstack/react-router";

import { RecentlyDeleted } from "../components/RecentlyDeleted.tsx";
import { Shell } from "../components/Shell.tsx";

export const Route = createFileRoute("/deleted")({
  component: () => (
    <Shell>
      <RecentlyDeleted />
    </Shell>
  ),
});
