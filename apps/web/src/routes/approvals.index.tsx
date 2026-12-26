import { createFileRoute, redirect } from "@tanstack/react-router";

/** An older address, in emails and links people kept. It is a part of Needs you now. */
export const Route = createFileRoute("/approvals/")({
  beforeLoad: () => {
    redirect({ throw: true, to: "/today", replace: true });
  },
});
