import { createFileRoute, Link } from "@tanstack/react-router";

import { Clear } from "../components/Clear.tsx";
import { Shell } from "../components/Shell.tsx";

/** Any address with no page. A route of its own, so it loads like every other page and keeps its background. */
export const Route = createFileRoute("/$")({
  component: () => (
    <Shell>
      <Clear title="There's no page here." art="gone">
        <Link to="/record">Back to your record</Link>
      </Clear>
    </Shell>
  ),
});
