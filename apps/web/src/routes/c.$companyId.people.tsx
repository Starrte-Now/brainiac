import { createFileRoute } from "@tanstack/react-router";

import { CompanyPeople } from "../components/CompanyPeople.tsx";
import { Shell } from "../components/Shell.tsx";

export const Route = createFileRoute("/c/$companyId/people")({
  component: function People() {
    const { companyId } = Route.useParams();
    return (
      <Shell companyId={companyId}>
        <CompanyPeople key={companyId} companyId={companyId} />
      </Shell>
    );
  },
});
