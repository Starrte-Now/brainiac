import { ArrowUpRight, CaretLeft, CaretRight } from "@phosphor-icons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { reopenChecklist } from "../onboarding.ts";
import { Background } from "./Background.tsx";
import { HotkeysHelp } from "./Hotkeys.tsx";

/** Pages with a place of their own, reached from Settings and leading back to it. */
export const IN_SETTINGS = /^\/(?:secrets|emails|backup|deleted)\/?$/;

const GUIDE = "https://github.com/Starrte-Now/kipi/tree/main/docs/user#readme";

const Words = ({ title, what }: { readonly title: string; readonly what: string }) => (
  <span>
    <strong>{title}</strong>
    <small>{what}</small>
  </span>
);

const Opens = () => <CaretRight size={16} aria-hidden />;

export function SettingsBack() {
  return (
    <Link to="/settings" className="back" data-back>
      <CaretLeft size={16} aria-hidden />
      Settings
    </Link>
  );
}

/** Everything that is set once or needed rarely, in one list. */
export function Settings() {
  const navigate = useNavigate();
  const [keys, setKeys] = useState(false);
  return (
    <section className="settings">
      <header className="pane-head">
        <h1>Settings</h1>
      </header>
      <ul>
        <li>
          {/* The Worker's own page, which holds what needs a passkey. */}
          <a href="/account" data-line>
            <Words title="AI access" what="Connect Claude or another AI, and choose what it sees" />
            <Opens />
          </a>
        </li>
        <li>
          <a href="/account#you" data-line>
            <Words title="Account" what="Sign-in, passkeys, plan and what you share" />
            <Opens />
          </a>
        </li>
        <li>
          <Link to="/secrets" data-line>
            <Words title="Secrets" what="Passwords and ID numbers, kept apart from your notes" />
            <Opens />
          </Link>
        </li>
        <li>
          <Link to="/emails" data-line>
            <Words title="Emails" what="Expiry reminders and weekly questions" />
            <Opens />
          </Link>
        </li>
        <li>
          <Background />
        </li>
        <li>
          <Link to="/backup" data-line>
            <Words title="Backup" what="Download everything, or bring it back" />
            <Opens />
          </Link>
        </li>
        <li>
          <Link to="/deleted" data-line>
            <Words title="Recently deleted" what="Kept 30 days" />
            <Opens />
          </Link>
        </li>
        <li className="settings-keys">
          <button type="button" onClick={() => setKeys(true)} data-line>
            <Words title="Keyboard shortcuts" what="Press ? on any page" />
            <Opens />
          </button>
        </li>
        <li>
          <button
            type="button"
            data-line
            onClick={() => {
              reopenChecklist();
              void navigate({ to: "/" });
            }}
          >
            <Words title="Getting started" what="Show the first steps again" />
            <Opens />
          </button>
        </li>
        <li>
          <a href={GUIDE} target="_blank" rel="noopener noreferrer" data-line>
            <Words title="Guide" what="How everything in Kipi works" />
            <ArrowUpRight size={16} aria-hidden />
          </a>
        </li>
      </ul>
      <HotkeysHelp open={keys} onOpenChange={setKeys} />
    </section>
  );
}
