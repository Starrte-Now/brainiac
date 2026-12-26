import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import {
  Buildings,
  CaretDown,
  ChatTeardropText,
  Check,
  GearSix,
  Plus,
  SignOut,
  UserCircle,
} from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "../toast.tsx";
import { useEffect, useState } from "react";

import type { SignedIn } from "../kipi-auth.d.ts";
import { ROLE_NAMES, useCompanies } from "../companies.ts";
import { letGo, reachable, useRecord } from "../record.ts";

type Known = Awaited<ReturnType<NonNullable<typeof globalThis.kipiAuth>["accounts"]>>;

const COLOURS = ["#ffb000", "#86d9a8", "#8fc7ff", "#ffa1b8", "#c9b6ff", "#ffd0a1"];
/** One account keeps its colour on every device, so a glance says whose record is open. */
const colourOf = (user: string) =>
  COLOURS[[...user].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 997, 7) % COLOURS.length];

const nameOf = ({ name, email }: SignedIn) => name || email || "You";

const Initial = ({ account }: { readonly account: SignedIn }) => (
  <span className="initial" style={{ background: colourOf(account.user) }} aria-hidden>
    {[...nameOf(account)][0]?.toUpperCase()}
  </span>
);

/** The page has let go of its record by now, so it opens again when nothing came of it. */
const failed = () => {
  toast.error("That didn't work. Check your connection and try again.");
  setTimeout(() => location.reload(), 2_500);
};

async function open(account: SignedIn) {
  if (account.current) return;
  await letGo();
  if (await globalThis.kipiAuth?.use(account.session).catch(() => false)) location.assign("/");
  else failed();
}

async function leave({ user }: SignedIn) {
  await letGo();
  const next = await globalThis.kipiAuth?.leave(user).catch(() => undefined);
  if (next === undefined) failed();
  else location.assign(next);
}

/** The companies the person is in, each a record to switch to like another account. */
function Companies() {
  const navigate = useNavigate();
  const { status } = useRecord();
  const listed = useCompanies(reachable(status));
  return (
    <>
      {listed?.invites.map((invite) => (
        <MenuItem
          key={invite.id}
          onSelect={() => void navigate({ to: "/join", search: { invite: invite.id } })}
        >
          <Buildings size={20} aria-hidden />
          <span className="who">
            <b>{invite.company}</b>
            <small>You're invited</small>
          </span>
        </MenuItem>
      ))}
      {listed?.companies.map(({ id, name, role }) => (
        <MenuItem key={id} onSelect={() => void navigate({ to: "/c/$companyId", params: { companyId: id } })}>
          <Buildings size={20} aria-hidden />
          <span className="who">
            <b>{name}</b>
            <small>{ROLE_NAMES[role].label}</small>
          </span>
        </MenuItem>
      ))}
      {listed && listed.companies.length + listed.invites.length > 0 && (
        <MenuSeparator className="accounts-line" />
      )}
    </>
  );
}

/**
 * Whose record this is, and what belongs to the person and not to a page: their other accounts, their companies,
 * settings and help. An initial alone, and the name too once there is more than one to mix up.
 */
export function Accounts({ onFeedback }: { readonly onFeedback: () => void }) {
  const navigate = useNavigate();
  const [known, setKnown] = useState<Known>();
  useEffect(() => {
    let left = false;
    // The script is served apart from the page, so while a new version goes out it can be one that can't list them.
    void Promise.resolve()
      .then(() => globalThis.kipiAuth?.accounts())
      .then(
        (accounts) => left || setKnown(accounts),
        // Without them the corner still has everything else.
        () => undefined,
      );
    return () => {
      left = true;
    };
  }, []);
  const here = known?.list.find((account) => account.current);
  const list = here && known ? known.list : [];
  const several = list.length > 1;
  return (
    <Menu presentation="auto">
      <MenuTrigger
        className="account"
        data-several={several || undefined}
        aria-label={here ? `${nameOf(here)}, account` : "Account"}
      >
        {here ? <Initial account={here} /> : <UserCircle size={24} />}
        {here && several && (
          <>
            <span className="account-name">{nameOf(here)}</span>
            <CaretDown size={12} weight="bold" aria-hidden />
          </>
        )}
      </MenuTrigger>
      <MenuContent className="accounts" align="end" sideOffset={8}>
        {list.map((account) => (
          <MenuItem
            key={account.session}
            className="account-row"
            aria-current={account.current || undefined}
            onSelect={() => void open(account)}
          >
            <Initial account={account} />
            <span className="who">
              <b>{nameOf(account)}</b>
              {account.name && <small>{account.email}</small>}
            </span>
            {account.current && <Check size={18} weight="bold" aria-label="Open now" />}
          </MenuItem>
        ))}
        {here && known?.canAdd && (
          <MenuItem onSelect={() => location.assign("/sign-in?add=1")}>
            <Plus size={20} aria-hidden />
            Add another account
          </MenuItem>
        )}
        {here && <MenuSeparator className="accounts-line" />}
        <Companies />
        <MenuItem onSelect={() => void navigate({ to: "/settings" })}>
          <GearSix size={20} aria-hidden />
          Settings
        </MenuItem>
        <MenuItem onSelect={onFeedback}>
          <ChatTeardropText size={20} aria-hidden />
          Something off? Tell us
        </MenuItem>
        <MenuItem onSelect={() => void navigate({ to: "/companies/new" })}>
          <Plus size={20} aria-hidden />
          Start a company
        </MenuItem>
        {here && (
          <MenuItem onSelect={() => void leave(here)}>
            <SignOut size={20} aria-hidden />
            {several ? `Sign out of ${nameOf(here)}` : "Sign out"}
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
