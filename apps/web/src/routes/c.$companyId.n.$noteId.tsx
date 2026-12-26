import { createFileRoute } from "@tanstack/react-router";

import { CompanyNotePage } from "../components/CompanyNote.tsx";

export const Route = createFileRoute("/c/$companyId/n/$noteId")({
  component: function CompanyNote() {
    const { companyId, noteId } = Route.useParams();
    return <CompanyNotePage key={noteId} companyId={companyId} noteId={noteId} />;
  },
});
