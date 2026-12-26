import { createFileRoute } from "@tanstack/react-router";

import { CompanyHome } from "../components/Company.tsx";

export const Route = createFileRoute("/c/$companyId/")({
  component: function Company() {
    const { companyId } = Route.useParams();
    return <CompanyHome key={companyId} companyId={companyId} />;
  },
});
