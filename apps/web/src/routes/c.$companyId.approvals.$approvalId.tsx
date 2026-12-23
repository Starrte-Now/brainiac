import { createFileRoute } from "@tanstack/react-router";

import { CompanyHome } from "../components/Company.tsx";
import { Shell } from "../components/Shell.tsx";

/** Where an agent sends an owner to approve a change in a company: its page, which lists what waits first. */
export const Route = createFileRoute("/c/$companyId/approvals/$approvalId")({
  component: function CompanyApproval() {
    const { companyId } = Route.useParams();
    return (
      <Shell companyId={companyId}>
        <CompanyHome key={companyId} companyId={companyId} />
      </Shell>
    );
  },
});
