import { createFileRoute } from "@tanstack/react-router";

import { JoinCompany, useInviteHere } from "../components/CompanyJoin.tsx";
import { Shell } from "../components/Shell.tsx";

export const Route = createFileRoute("/join")({
  validateSearch: (search): { invite?: string } =>
    typeof search["invite"] === "string" ? { invite: search["invite"] } : {},
  component: function Join() {
    const { invite } = Route.useSearch();
    const claim = useInviteHere(invite);
    return (
      <Shell>
        <JoinCompany claim={claim} />
      </Shell>
    );
  },
});
