import { createFileRoute } from "@tanstack/react-router";

import { TypeIn } from "../components/TypeIn.tsx";

export const Route = createFileRoute("/new")({
  validateSearch: (search): { kind?: string } =>
    typeof search["kind"] === "string" ? { kind: search["kind"] } : {},
  component: TypeIn,
});
