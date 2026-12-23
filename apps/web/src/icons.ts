import {
  FileAudio,
  FileCsv,
  FileDoc,
  File as FileBlank,
  FileImage,
  FilePdf,
  FileText,
  FileVideo,
  FileXls,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";

export function fileIcon(mime: string): Icon {
  if (mime === "application/pdf") return FilePdf;
  if (mime === "text/csv") return FileCsv;
  if (mime.endsWith("spreadsheetml.sheet")) return FileXls;
  if (mime.endsWith("wordprocessingml.document")) return FileDoc;
  if (mime.startsWith("image/")) return FileImage;
  if (mime.startsWith("audio/")) return FileAudio;
  if (mime.startsWith("video/")) return FileVideo;
  if (mime.startsWith("text/")) return FileText;
  return FileBlank;
}
