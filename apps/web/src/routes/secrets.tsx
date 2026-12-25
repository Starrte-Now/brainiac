import { createFileRoute } from "@tanstack/react-router";

import { Secrets } from "../components/Secrets.tsx";

export const Route = createFileRoute("/secrets")({
  component: Secrets,
});
