import { useCallback, useState } from "react";

export function MediaPlayer(props: {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly label: string;
}) {
  const [failed, setFailed] = useState(false);
  const attach = useCallback(
    (player: HTMLMediaElement | null) => {
      if (!player) return;
      const url = URL.createObjectURL(new Blob([props.bytes.slice()], { type: props.mime }));
      player.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [props.bytes, props.mime],
  );
  if (failed) return <p role="alert">This browser can't play this file. Download it to play it elsewhere.</p>;
  return props.mime.startsWith("video/") ? (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- a person's own recording has no caption track to load.
    <video
      className="media"
      ref={attach}
      controls
      preload="metadata"
      aria-label={props.label}
      onError={() => setFailed(true)}
    />
  ) : (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- a person's own recording has no caption track to load.
    <audio
      className="media"
      ref={attach}
      controls
      preload="metadata"
      aria-label={props.label}
      onError={() => setFailed(true)}
    />
  );
}
