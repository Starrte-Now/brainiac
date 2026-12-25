import { createFileRoute } from "@tanstack/react-router";

import { NotePane } from "../components/NotePane.tsx";

export const Route = createFileRoute("/n/$noteId")({
  component: function Note() {
    const { noteId } = Route.useParams();
    return <NotePane key={noteId} noteId={noteId} />;
  },
});
