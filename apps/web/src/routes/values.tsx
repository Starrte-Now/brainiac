import { createFileRoute } from "@tanstack/react-router";

import { Shell } from "../components/Shell.tsx";
import { Values } from "../components/Values.tsx";

export const Route = createFileRoute("/values")({
  component: () => (
    <Shell>
      <Values />
    </Shell>
  ),
});
