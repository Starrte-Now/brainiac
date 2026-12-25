import { createFileRoute } from "@tanstack/react-router";

import { Backup } from "../components/Backup.tsx";

export const Route = createFileRoute("/backup")({
  component: Backup,
});
