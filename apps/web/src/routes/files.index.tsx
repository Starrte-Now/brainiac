import { createFileRoute, Navigate } from "@tanstack/react-router";

/** Where the files were before they became home. Links from then still land on them. */
export const Route = createFileRoute("/files/")({
  component: () => <Navigate to="/" replace />,
});
