import { createFileRoute } from "@tanstack/react-router";

import { CompanyPeople } from "../components/CompanyPeople.tsx";

export const Route = createFileRoute("/c/$companyId/people")({
  component: function People() {
    const { companyId } = Route.useParams();
    return <CompanyPeople key={companyId} companyId={companyId} />;
  },
});
