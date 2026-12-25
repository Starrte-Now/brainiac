import {
  Article,
  Books,
  Briefcase,
  CalendarBlank,
  Certificate,
  Envelope,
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
  HandHeart,
  IdentificationCard,
  LinkSimple,
  ListChecks,
  MapPin,
  Microphone,
  Note,
  PaperPlaneTilt,
  Repeat,
  Signpost,
  Sparkle,
  Trophy,
  User,
  UserCircle,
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

const KINDS: ReadonlyMap<string, Icon> = new Map([
  ["Application", PaperPlaneTilt],
  ["Education", GraduationCap],
  ["TestScore", Exam],
  ["Role", Briefcase],
  ["Project", FolderSimple],
  ["Paper", Article],
  ["Award", Trophy],
  ["Certificate", Certificate],
  ["Course", Books],
  ["Volunteering", HandHeart],
  ["Talk", Microphone],
  ["Document", FileText],
  ["IdDocument", IdentificationCard],
  ["Letter", Envelope],
  ["Person", User],
  ["Profile", UserCircle],
  ["Me", UserCircle],
  ["Link", LinkSimple],
  ["Diary", CalendarBlank],
  ["Decision", Signpost],
  ["Signal", ListChecks],
  ["Place", MapPin],
  ["Loop", Repeat],
  ["Skills", Sparkle],
]);

/** A kind of note by its picture, whether it's named as the record stores it or as it's read ("Test Score"). */
export const kindIcon = (type: string): Icon => KINDS.get(type.replaceAll(" ", "")) ?? Note;
