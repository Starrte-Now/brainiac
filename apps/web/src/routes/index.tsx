import { createFileRoute } from "@tanstack/react-router";

import { Shell } from "../components/Shell.tsx";
import { Today } from "../components/Today.tsx";

export const Route = createFileRoute("/")({
  component: () => (
    <Shell>
      <Today />
    </Shell>
  ),
});
