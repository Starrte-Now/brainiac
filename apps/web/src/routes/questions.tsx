import { createFileRoute } from "@tanstack/react-router";

import { Questions } from "../components/Questions.tsx";

export const Route = createFileRoute("/questions")({
  component: Questions,
});
