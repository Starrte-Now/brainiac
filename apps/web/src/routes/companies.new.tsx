import { createFileRoute } from "@tanstack/react-router";

import { StartCompany } from "../components/CompanyJoin.tsx";
import { Shell } from "../components/Shell.tsx";

export const Route = createFileRoute("/companies/new")({
  component: () => (
    <Shell>
      <StartCompany />
    </Shell>
  ),
});
