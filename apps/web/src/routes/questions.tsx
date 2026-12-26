import { createFileRoute, redirect } from "@tanstack/react-router";

/** An older address, in emails and links people kept. It is a part of Needs you now. */
export const Route = createFileRoute("/questions")({
  beforeLoad: ({ location }) => {
    redirect({ throw: true, to: "/today", hash: location.hash || "questions", replace: true });
  },
});
