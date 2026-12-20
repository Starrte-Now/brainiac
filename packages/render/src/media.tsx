import { useEffect, useState } from "react";

export function MediaPlayer(props: {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly label: string;
}) {
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([props.bytes.slice()], { type: props.mime }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [props.bytes, props.mime]);
  if (failed) return <p role="alert">This browser can't play this file. Download it to play it elsewhere.</p>;
  if (!src) return null;
  return props.mime.startsWith("video/") ? (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- a person's own recording has no caption track to load.
    <video
      className="media"
      src={src}
      controls
      preload="metadata"
      aria-label={props.label}
      onError={() => setFailed(true)}
    />
  ) : (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- a person's own recording has no caption track to load.
    <audio
      className="media"
      src={src}
      controls
      preload="metadata"
      aria-label={props.label}
      onError={() => setFailed(true)}
    />
  );
}
