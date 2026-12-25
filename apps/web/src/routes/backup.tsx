import { createFileRoute } from "@tanstack/react-router";

import { Backup } from "../components/Backup.tsx";
import { Shell } from "../components/Shell.tsx";

export const Route = createFileRoute("/backup")({
  component: () => (
    <Shell>
      <Backup />
    </Shell>
  ),
});
