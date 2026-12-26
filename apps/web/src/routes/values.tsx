import { createFileRoute } from "@tanstack/react-router";

import { Values } from "../components/Values.tsx";

export const Route = createFileRoute("/values")({
  component: Values,
});
