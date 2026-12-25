import { createFileRoute } from "@tanstack/react-router";

import { Today } from "../components/Today.tsx";

export const Route = createFileRoute("/today")({
  component: Today,
});
