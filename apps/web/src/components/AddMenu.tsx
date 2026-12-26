import { FileArrowUp, Key, PencilSimple, Plus } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { useRef } from "react";

import { useUpload } from "./AddFile.tsx";

/** The way to put anything in the record, from every page. */
export function AddMenu({
  open,
  onOpenChange,
  phone = false,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly phone?: boolean;
}) {
  const upload = useUpload();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Menu open={open} onOpenChange={onOpenChange} presentation="auto">
        <MenuTrigger className="add-menu" data-key={phone ? undefined : "a"}>
          <Plus size={phone ? 23 : 17} weight="bold" aria-hidden />
          Add
        </MenuTrigger>
        <MenuContent className="accounts" align={phone ? "center" : "end"} sideOffset={8}>
          <MenuItem onSelect={() => input.current?.click()}>
            <FileArrowUp size={22} aria-hidden />
            <span className="who">
              <b>Files</b>
              <small>PDFs, photos, scans</small>
            </span>
          </MenuItem>
          <MenuItem onSelect={() => void navigate({ to: "/new" })}>
            <PencilSimple size={22} aria-hidden />
            <span className="who">
              <b>Type it in</b>
              <small>A score, a job, a deadline</small>
            </span>
          </MenuItem>
          <MenuItem onSelect={() => void navigate({ to: "/secrets", search: { add: true } })}>
            <Key size={22} aria-hidden />
            <span className="who">
              <b>A password or ID</b>
              <small>A passport number, a login</small>
            </span>
          </MenuItem>
        </MenuContent>
      </Menu>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Files to add"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          void upload(files);
        }}
      />
    </>
  );
}
