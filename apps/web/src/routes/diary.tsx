import { createFileRoute } from "@tanstack/react-router";

import { DiaryPage } from "../components/DiaryPage.tsx";

export const Route = createFileRoute("/diary")({
  component: DiaryPage,
});
