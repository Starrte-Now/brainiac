import { Menu } from "@base-ui/react/menu";
import { CaretDown, Check, GearSix, Plus, SignOut, UserCircle } from "@phosphor-icons/react";
import { toast } from "@yusufceng1z/ding-react";
import { useEffect, useState } from "react";

import type { SignedIn } from "../kipi-auth.d.ts";
import { letGo } from "../record.ts";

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

/** Whose record this is: an initial alone, and the name too once there is more than one to mix up. */
export function Accounts({ phone }: { readonly phone: boolean }) {
  const [known, setKnown] = useState<Known>();
  useEffect(() => {
    let left = false;
    // The script is served apart from the page, so while a new version goes out it can be one that can't list them.
    void Promise.resolve()
      .then(() => globalThis.kipiAuth?.accounts())
      .then(
        (accounts) => left || setKnown(accounts),
        // Without them the corner still leads to the account page.
        () => undefined,
      );
    return () => {
      left = true;
    };
  }, []);
  const here = known?.list.find((account) => account.current);
  if (!known || !here)
    return (
      <a href="/account" className="account" aria-label="Account">
        <UserCircle size={24} />
      </a>
    );
  const several = known.list.length > 1;
  return (
    <Menu.Root modal={phone}>
      <Menu.Trigger
        className="account"
        data-several={several || undefined}
        aria-label={`${nameOf(here)}, account`}
      >
        <Initial account={here} />
        {several && (
          <>
            <span className="account-name">{nameOf(here)}</span>
            <CaretDown size={12} weight="bold" aria-hidden />
          </>
        )}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Backdrop className="accounts-behind" />
        <Menu.Positioner className="accounts-at" align="end" sideOffset={8}>
          <Menu.Popup className="accounts">
            {known.list.map((account) => (
              <Menu.Item
                key={account.session}
                className="account-row"
                aria-current={account.current || undefined}
                onClick={() => void open(account)}
              >
                <Initial account={account} />
                <span className="who">
                  <b>{nameOf(account)}</b>
                  {account.name && <small>{account.email}</small>}
                </span>
                {account.current && <Check size={18} weight="bold" aria-label="Open now" />}
              </Menu.Item>
            ))}
            {known.canAdd && (
              <Menu.Item onClick={() => location.assign("/sign-in?add=1")}>
                <Plus size={20} aria-hidden />
                Add another account
              </Menu.Item>
            )}
            <Menu.Separator className="accounts-line" />
            <Menu.Item onClick={() => location.assign("/account")}>
              <GearSix size={20} aria-hidden />
              Account settings
            </Menu.Item>
            <Menu.Item onClick={() => void leave(here)}>
              <SignOut size={20} aria-hidden />
              {several ? `Sign out of ${nameOf(here)}` : "Sign out"}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
