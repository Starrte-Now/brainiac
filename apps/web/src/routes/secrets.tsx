import { createFileRoute } from "@tanstack/react-router";

import { Secrets } from "../components/Secrets.tsx";

export const Route = createFileRoute("/secrets")({
  validateSearch: (search): { add?: true } => (search["add"] === undefined ? {} : { add: true }),
  component: Secrets,
});
