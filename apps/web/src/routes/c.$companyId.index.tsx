import { createFileRoute } from "@tanstack/react-router";

import { CompanyHome } from "../components/Company.tsx";
import { Shell } from "../components/Shell.tsx";

export const Route = createFileRoute("/c/$companyId/")({
  component: function Company() {
    const { companyId } = Route.useParams();
    return (
      <Shell companyId={companyId}>
        <CompanyHome key={companyId} companyId={companyId} />
      </Shell>
    );
  },
});
