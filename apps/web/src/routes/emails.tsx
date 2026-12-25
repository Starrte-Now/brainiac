import { createFileRoute } from "@tanstack/react-router";

import { Emails } from "../components/Emails.tsx";

export const Route = createFileRoute("/emails")({
  component: Emails,
});
