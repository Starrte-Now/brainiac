import { createFileRoute } from "@tanstack/react-router";

import { FilePage } from "../components/FilePage.tsx";

export const Route = createFileRoute("/files/$fileId")({
  component: function File() {
    const { fileId } = Route.useParams();
    return <FilePage key={fileId} fileId={fileId} />;
  },
});
