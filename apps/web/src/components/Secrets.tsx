import { ulid } from "@kipi/core";
import { useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useState } from "react";
import type { InputHTMLAttributes } from "react";

import { sign } from "../approve.ts";
import { ask, jsonPost } from "../ask.ts";
import { stringField } from "../decode.ts";
import { forgetSecret, listSecrets, POLICIES, saveSecret } from "../secrets.ts";
import type { Policy, Secret, SecretInput } from "../secrets.ts";
import { toast } from "../toast.tsx";
import { ApproveButton } from "./Approval.tsx";
import { Art } from "./Art.tsx";
import { ListLoading } from "./Loading.tsx";
import { Pick } from "./Pick.tsx";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { LIST } from "../motion.ts";

function useSave(onSaved: () => void) {
  const [asked, setAsked] = useState<{ readonly input: SecretInput; readonly challenge: string }>();
  const [error, setError] = useState<string>();
  const save = async (input: SecretInput) => {
    setAsked(undefined);
    setError(undefined);
    const saved = await saveSecret(input);
    if ("challenge" in saved) return setAsked({ input, challenge: saved.challenge });
    if ("error" in saved) return setError(saved.error);
    onSaved();
  };
  const approve = async () => {
    if (!asked) return undefined;
    const signed = await sign(asked.challenge);
    if ("error" in signed) return signed;
    const saved = await saveSecret({ ...asked.input, challenge: signed.challenge });
    if ("error" in saved) return saved;
    if ("challenge" in saved) return { error: "It changed since you signed. Sign again." };
    setAsked(undefined);
    onSaved();
    return undefined;
  };
  const cancel = () => setAsked(undefined);
  return { asked, error, save, approve, cancel };
}

function PolicySelect({
  id,
  value,
  onChange,
}: {
  readonly id: string;
  readonly value: Policy;
  readonly onChange: (policy: Policy) => void;
}) {
  return (
    <Pick
      id={id}
      value={value}
      options={POLICIES.map(({ policy, label }) => ({ value: policy, label }))}
      onPick={(next) => {
        const picked = POLICIES.find(({ policy }) => policy === next);
        if (picked) onChange(picked.policy);
      }}
    />
  );
}

function Asked({
  name,
  approve,
  cancel,
}: {
  readonly name: string;
  readonly approve: () => Promise<{ readonly error: string } | undefined>;
  readonly cancel: () => void;
}) {
  return (
    <div className="approval" role="status">
      <p>Filling {name} without asking hands it out more freely, so it needs your passkey.</p>
      <ApproveButton approve={approve} />{" "}
      <button type="button" className="ghost" onClick={cancel}>
        Cancel
      </button>
    </div>
  );
}

/** Every form asks for these, so they are for no one site (`fillsAnywhere`, packages/base/src/secrets.ts). */
const IDS = /^(?:passport|national-id|nid|id|visa|license)\./;

function SecretRow({ secret, onChange }: { readonly secret: Secret; readonly onChange: () => void }) {
  const id = useId();
  const [domain, setDomain] = useState(secret.domain ?? "");
  const [policy, setPolicy] = useState(secret.policy);
  const [forgetting, setForgetting] = useState(false);
  const [forgetError, setForgetError] = useState<string>();
  const { asked, error, save, approve, cancel } = useSave(onChange);
  const [changing, setChanging] = useState(false);
  const changed = domain.trim() !== (secret.domain ?? "") || policy !== secret.policy;
  const forget = async () => {
    const failed = await forgetSecret(secret.name);
    setForgetError(failed?.error);
    if (!failed) onChange();
  };
  if (!changing)
    return (
      <li className="secret said">
        <div>
          <strong className="name">{secret.name}</strong>
          <p>
            {secret.policy !== "never" && secret.domain === null && IDS.test(secret.name) ? (
              "Fills on any site, once your passkey says so."
            ) : secret.policy === "never" || secret.domain === null ? (
              "Fills nowhere."
            ) : (
              <>
                Fills on <b>{secret.domain}</b>
                {secret.policy === "ask" ? ", once your passkey says so." : " without asking."}
              </>
            )}
          </p>
        </div>
        <button type="button" aria-label={`Change ${secret.name}`} onClick={() => setChanging(true)}>
          Change
        </button>
      </li>
    );
  return (
    <li className="secret">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save({ name: secret.name, domain: domain.trim() === "" ? null : domain, policy });
        }}
      >
        <strong className="name">{secret.name}</strong>
        <label htmlFor={`${id}-domain`}>Fills on</label>
        <input
          id={`${id}-domain`}
          value={domain}
          placeholder="Nowhere yet: add the portal's address"
          onChange={(event) => setDomain(event.currentTarget.value)}
        />
        <label htmlFor={`${id}-policy`}>When</label>
        <PolicySelect id={`${id}-policy`} value={policy} onChange={setPolicy} />
        <div className="actions">
          <button type="submit" className="primary" disabled={!changed}>
            Save
          </button>
          {!forgetting && (
            <button type="button" onClick={() => setChanging(false)}>
              Cancel
            </button>
          )}
          {forgetting ? (
            <>
              <span className="muted small">Remove {secret.name}?</span>
              <button type="button" className="danger" onClick={() => void forget()}>
                Remove
              </button>
              <button type="button" className="ghost" onClick={() => setForgetting(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="ghost" onClick={() => setForgetting(true)}>
              Forget
            </button>
          )}
        </div>
      </form>
      {(error ?? forgetError) && (
        <p className="error small" role="alert">
          {error ?? forgetError}
        </p>
      )}
      {asked && <Asked name={secret.name} approve={approve} cancel={cancel} />}
    </li>
  );
}

const KINDS = [
  { id: "passport", label: "Passport" },
  { id: "national-id", label: "National ID" },
  { id: "login", label: "Website login" },
  { id: "other", label: "Something else" },
] as const;
type KindId = (typeof KINDS)[number]["id"];

/** A name the vault takes, from words a person typed. */
const slug = (words: string) =>
  words
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9.]+/g, "-")
    .replaceAll(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 60);

const hostOf = (address: string) => {
  const typed = address.trim();
  return URL.parse(/^https?:/.test(typed) ? typed : `https://${typed}`)?.hostname.replace(/^www\./, "") ?? "";
};

/** Asks what it is first, then only what that kind needs. Its name in the vault is made from the answers. */
function NewSecret({
  taken,
  onSaved,
}: {
  /** What is saved already. One under the same name takes its place, so that is said first. */
  readonly taken: ReadonlyArray<string>;
  readonly onSaved: () => void;
}) {
  const id = useId();
  const [kind, setKind] = useState<KindId>("passport");
  const [value, setValue] = useState("");
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [expires, setExpires] = useState("");
  const [policy, setPolicy] = useState<Policy>("ask");
  const document = kind === "passport" || kind === "national-id";
  // Only an ID's name may begin like one: those fill on any site, and what they hold is masked for an AI.
  const name = document
    ? `${kind}.${slug(label)}`
    : kind === "login"
      ? `login.${slug(hostOf(address))}`
      : `other.${slug(label).replaceAll(".", "-")}`;
  const ready = value !== "" && (kind === "login" ? hostOf(address) !== "" : slug(label) !== "");
  const done = async () => {
    // Its note keeps who issued it and when it ends, so Kipi can say so in time. The number stays in the vault.
    if (document) {
      const title = `${kind === "passport" ? "Passport" : "National ID"}, ${label.trim()}`;
      const fields = {
        title,
        kind,
        issuer: label.trim(),
        number: `secret:${name}`,
        ...(expires && { expires }),
      };
      const kept = await ask(
        "/api/notes",
        jsonPost({ id: ulid(), type: "IdDocument", fields, text: "" }),
        stringField("noteId"),
      );
      if (kept.kind !== "ok") toast.error("The number is saved. Kipi couldn't keep when it expires.");
    }
    toast.success("Saved");
    setValue("");
    setLabel("");
    setAddress("");
    setExpires("");
    setPolicy("ask");
    onSaved();
  };
  const { asked, error, save, approve, cancel } = useSave(() => void done());
  const field = (
    key: string,
    words: string,
    text: string,
    set: (text: string) => void,
    more: InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <>
      <label htmlFor={`${id}-${key}`}>{words}</label>
      <input
        id={`${id}-${key}`}
        value={text}
        autoComplete="off"
        onChange={(event) => set(event.currentTarget.value)}
        {...more}
      />
    </>
  );
  return (
    <form
      className="new-secret"
      onSubmit={(event) => {
        event.preventDefault();
        const site = address.trim();
        void save({
          name,
          value,
          domain: document || site === "" ? null : /^https?:/.test(site) ? site : `https://${site}`,
          policy,
        });
      }}
    >
      <h2>What do you want to save?</h2>
      <div className="secret-kinds" role="group" aria-label="What it is">
        {KINDS.map((one) => (
          <button
            key={one.id}
            type="button"
            aria-pressed={one.id === kind}
            className={one.id === kind ? "primary" : undefined}
            onClick={() => setKind(one.id)}
          >
            {one.label}
          </button>
        ))}
      </div>
      {document && (
        <>
          {field("number", kind === "passport" ? "Passport number" : "ID number", value, setValue)}
          {field("issuer", "Country that issued it", label, setLabel, { placeholder: "e.g. Bangladesh" })}
          {field("expires", "Expires (optional)", expires, setExpires, { type: "date" })}
        </>
      )}
      {kind === "login" && (
        <>
          {field("site", "Website", address, setAddress, {
            placeholder: "e.g. campus.tum.de",
            inputMode: "url",
          })}
          {field("password", "Password", value, setValue, { type: "password", autoComplete: "new-password" })}
        </>
      )}
      {kind === "other" && (
        <>
          {field("what", "What is it?", label, setLabel, { placeholder: "e.g. Student number" })}
          {field("value", "What to keep", value, setValue, {
            type: "password",
            autoComplete: "new-password",
          })}
          {field("where", "Website it's for (optional)", address, setAddress, { inputMode: "url" })}
        </>
      )}
      <details>
        <summary>When it fills in a form</summary>
        <label htmlFor={`${id}-policy`} className="sr-only">
          When it fills in a form
        </label>
        <PolicySelect id={`${id}-policy`} value={policy} onChange={setPolicy} />
      </details>
      {policy === "ask" && <p className="muted">Kipi asks for your passkey each time it fills it in.</p>}
      {ready && taken.includes(name) && (
        <p className="warn">This takes the place of the one saved as {name}.</p>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={!ready}>
          Save it
        </button>
      </div>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      {asked && <Asked name={asked.input.name} approve={approve} cancel={cancel} />}
    </form>
  );
}

export function Secrets() {
  const [secrets, setSecrets] = useState<ReadonlyArray<Secret> | null>();
  const reload = useCallback(() => {
    void listSecrets().then((listed) => setSecrets(listed ?? null));
  }, []);
  useEffect(reload, [reload]);
  const [adding, setAdding] = useState(useSearch({ strict: false }).add === true);
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const saved = () => {
    setAdding(false);
    reload();
  };
  return (
    <section className="secrets">
      <header className="pane-head">
        {secrets?.length === 0 && <Art of="sealed" />}
        <h1>Passwords and IDs</h1>
        <p className="muted">
          Logins and ID numbers, kept apart from your notes. The Kipi extension fills each one only on the
          site it's saved for, or where your passkey says so. No AI reads one unless you allow{" "}
          <a href="/account#connection-permissions">direct reads</a>.
        </p>
      </header>
      {secrets === undefined ? (
        <ListLoading label="Loading your passwords and IDs" />
      ) : secrets === null ? (
        <p className="empty">These load when you're online.</p>
      ) : (
        <>
          {secrets.length > 0 && (
            <ul ref={list}>
              {secrets.map((secret) => (
                <SecretRow
                  key={JSON.stringify([secret.name, secret.domain, secret.policy])}
                  secret={secret}
                  onChange={reload}
                />
              ))}
            </ul>
          )}
          {secrets.length === 0 || adding ? (
            <NewSecret taken={secrets.map((secret) => secret.name)} onSaved={saved} />
          ) : (
            <p className="more-secrets">
              <button type="button" onClick={() => setAdding(true)}>
                Save another
              </button>
            </p>
          )}
        </>
      )}
    </section>
  );
}
