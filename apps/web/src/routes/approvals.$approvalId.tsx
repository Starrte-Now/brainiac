import { createFileRoute } from "@tanstack/react-router";

import { Approvals } from "../components/Approvals.tsx";

export const Route = createFileRoute("/approvals/$approvalId")({
  component: function Approval() {
    const { approvalId } = Route.useParams();
    return <Approvals key={approvalId} approvalId={approvalId} />;
  },
});
