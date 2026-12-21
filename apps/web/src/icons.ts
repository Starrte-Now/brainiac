import {
  AirplaneTilt,
  Article,
  Briefcase,
  Certificate,
  Exam,
  FileAudio,
  FileCsv,
  FileDoc,
  File as FileBlank,
  FileImage,
  FilePdf,
  FileText,
  FileVideo,
  FileXls,
  FolderSimple,
  GraduationCap,
  IdentificationCard,
  LinkSimple,
  Note,
  PaperPlaneTilt,
  RocketLaunch,
  Trophy,
  UserCircle,
} from "@phosphor-icons/react";
import { createElement } from "react";
import type { Icon, IconProps } from "@phosphor-icons/react";

const TYPES: Readonly<Record<string, Icon>> = {
  Education: GraduationCap,
  TestScore: Exam,
  Role: Briefcase,
  Paper: Article,
  Project: RocketLaunch,
  Award: Trophy,
  Certificate,
  Trip: AirplaneTilt,
  IdDocument: IdentificationCard,
  Person: UserCircle,
  Profile: LinkSimple,
  Application: PaperPlaneTilt,
  Letter: FileText,
  Folder: FolderSimple,
};

export function NoteTypeIcon({ type, ...props }: IconProps & { readonly type: string }) {
  return createElement(TYPES[type] ?? Note, props);
}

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
