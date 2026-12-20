import { useState } from "react";

export function ImageViewer({ src, alt }: { readonly src: string; readonly alt: string }) {
  const [full, setFull] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return <p role="alert">This image could not load.</p>;
  return (
    <button type="button" className="image" data-full={full} onClick={() => setFull(!full)}>
      <img src={src} alt={alt} onError={() => setFailed(true)} referrerPolicy="no-referrer" />
    </button>
  );
}

export function SandboxedFrame({ src, title }: { readonly src: string; readonly title: string }) {
  return <iframe className="sandboxed" src={src} title={title} sandbox="" referrerPolicy="no-referrer" />;
}
