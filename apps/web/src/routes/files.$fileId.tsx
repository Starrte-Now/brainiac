import { createFileRoute } from "@tanstack/react-router";

import { FilePage } from "../components/FilePage.tsx";
import { Shell } from "../components/Shell.tsx";

export const Route = createFileRoute("/files/$fileId")({
  component: function File() {
    const { fileId } = Route.useParams();
    return (
      <Shell fileId={fileId}>
        <FilePage key={fileId} fileId={fileId} />
      </Shell>
    );
  },
});
