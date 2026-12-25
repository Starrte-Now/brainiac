import { createFileRoute, Navigate } from "@tanstack/react-router";

/** Where the data was before it became home. Links from then still land on it, at the kind they name. */
export const Route = createFileRoute("/record")({
  component: () => <Navigate to="/" search hash replace />,
});
