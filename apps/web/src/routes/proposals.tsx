import { createFileRoute } from "@tanstack/react-router";

import { Proposals } from "../components/Proposals.tsx";

export const Route = createFileRoute("/proposals")({
  component: Proposals,
});
