import { createFileRoute } from "@tanstack/react-router";

import { DiaryPage } from "../components/DiaryPage.tsx";
import { Shell } from "../components/Shell.tsx";

export const Route = createFileRoute("/diary")({
  component: () => (
    <Shell>
      <DiaryPage />
    </Shell>
  ),
});
