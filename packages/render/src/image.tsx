import { useEffect, useState } from "react";

/** Passport and visa photo sizes, in millimetres. A square one is the 2 by 2 inch photo. */
const PHOTO_SIZES = [
  { width: 35, height: 45, name: "35 × 45 mm" },
  { width: 50, height: 70, name: "50 × 70 mm" },
  { width: 33, height: 48, name: "33 × 48 mm" },
  { width: 40, height: 60, name: "40 × 60 mm" },
  { width: 51, height: 51, name: "2 × 2 in" },
];

/** The photo size a picture is the shape of, and whether it has the 300 dots an inch a print asks for. */
export function photoSize(
  width: number,
  height: number,
): { readonly name: string; readonly prints: boolean } | undefined {
  const shape = width / height;
  const size = PHOTO_SIZES.find((s) => Math.abs(s.width / s.height - shape) < 0.012);
  return size && { name: size.name, prints: width >= (size.width / 25.4) * 300 * 0.98 };
}

export function ImageViewer({
  src,
  alt,
  photo = false,
}: {
  readonly src: string;
  readonly alt: string;
  /** A photo of the person: say which photo size it is. */
  readonly photo?: boolean;
}) {
  const [size, setSize] = useState<{ readonly width: number; readonly height: number }>();
  const fits = size && photoSize(size.width, size.height);
  const [full, setFull] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return <p role="alert">This image could not load.</p>;
  return (
    <figure className="picture">
      <button type="button" className="image" data-full={full} onClick={() => setFull(!full)}>
        <img
          src={src}
          alt={alt}
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
            setSize({ width: naturalWidth, height: naturalHeight })
          }
          onError={() => setFailed(true)}
          referrerPolicy="no-referrer"
        />
      </button>
      {photo && size && (
        <figcaption>
          <strong>{fits ? fits.name : "Not a standard photo size"}</strong>
          {` ${size.width} × ${size.height} pixels${fits ? (fits.prints ? ", sharp enough to print" : ", too small to print well") : ""}`}
        </figcaption>
      )}
    </figure>
  );
}

/**
 * An iPhone's photo. Safari draws HEIC itself; other browsers get a JPEG made here, by a decoder that loads only
 * when it's needed. Nothing leaves the device either way.
 */
export function HeicViewer({
  bytes,
  mime,
  alt,
}: {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly alt: string;
}) {
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url: string | undefined;
    let left = false;
    const show = (blob: Blob) => {
      if (left) return;
      url = URL.createObjectURL(blob);
      setSrc(url);
    };
    const original = new Blob([bytes.slice()], { type: mime });
    createImageBitmap(original)
      .then((bitmap) => {
        bitmap.close();
        return original;
      })
      .catch(async () => {
        const { heicTo } = await import("heic-to");
        return heicTo({ blob: original, type: "image/jpeg", quality: 0.9 });
      })
      .then(show, () => setFailed(true));
    return () => {
      left = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [bytes, mime]);
  if (failed) return <p role="alert">This photo could not be read.</p>;
  return src ? <ImageViewer src={src} alt={alt} /> : <p className="muted">Opening the photo…</p>;
}

export function SandboxedFrame({ src, title }: { readonly src: string; readonly title: string }) {
  return <iframe className="sandboxed" src={src} title={title} sandbox="" referrerPolicy="no-referrer" />;
}
