import { createFileRoute } from "@tanstack/react-router";

import { Review } from "../components/Review.tsx";

export const Route = createFileRoute("/review")({
  validateSearch: (search): { from?: string } =>
    typeof search["from"] === "string" ? { from: search["from"] } : {},
  component: function ReviewPage() {
    const { from } = Route.useSearch();
    return <Review key={from} from={from} />;
  },
});
