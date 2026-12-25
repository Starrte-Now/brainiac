import { createFileRoute } from "@tanstack/react-router";

import { StartCompany } from "../components/CompanyJoin.tsx";

export const Route = createFileRoute("/companies/new")({
  component: StartCompany,
});
