import { createFileRoute } from "@tanstack/react-router";

import { Approvals } from "../components/Approvals.tsx";

export const Route = createFileRoute("/approvals/")({
  component: Approvals,
});
