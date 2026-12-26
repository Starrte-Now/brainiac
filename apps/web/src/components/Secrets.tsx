import { useCallback, useEffect, useId, useState } from "react";

import { sign } from "../approve.ts";
import { forgetSecret, listSecrets, POLICIES, saveSecret } from "../secrets.ts";
import type { Policy, Secret, SecretInput } from "../secrets.ts";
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
    if ("challenge" in saved) return { error: "This secret changed since you signed. Sign again." };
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
            {secret.policy === "never" || secret.domain === null ? (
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
              <span className="muted small">Remove {secret.name} from your vault?</span>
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

function NewSecret({ onSaved }: { readonly onSaved: () => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [domain, setDomain] = useState("");
  const [policy, setPolicy] = useState<Policy>("ask");
  const done = () => {
    setName("");
    setValue("");
    setDomain("");
    setPolicy("ask");
    onSaved();
  };
  const { asked, error, save, approve, cancel } = useSave(done);
  return (
    <form
      className="new-secret"
      onSubmit={(event) => {
        event.preventDefault();
        void save({ name: name.trim(), value, domain: domain.trim() === "" ? null : domain, policy });
      }}
    >
      <h2>Save a secret</h2>
      <label htmlFor={`${id}-name`}>Name</label>
      <input
        id={`${id}-name`}
        value={name}
        placeholder="portal.tum"
        required
        autoComplete="off"
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <label htmlFor={`${id}-value`}>Value</label>
      <input
        id={`${id}-value`}
        type="password"
        value={value}
        required
        autoComplete="off"
        onChange={(event) => setValue(event.currentTarget.value)}
      />
      <label htmlFor={`${id}-domain`}>Address</label>
      <input
        id={`${id}-domain`}
        value={domain}
        placeholder="https://campus.tum.de/login"
        onChange={(event) => setDomain(event.currentTarget.value)}
      />
      <label htmlFor={`${id}-policy`}>When</label>
      <PolicySelect id={`${id}-policy`} value={policy} onChange={setPolicy} />
      <div className="actions">
        <button type="submit" className="primary" disabled={!name.trim() || !value}>
          Save secret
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
  const [adding, setAdding] = useState(false);
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const saved = () => {
    setAdding(false);
    reload();
  };
  return (
    <section className="secrets">
      <header className="pane-head">
        {secrets?.length === 0 && <Art of="sealed" />}
        <h1>Secrets</h1>
        <p className="muted">
          Portal logins and ID numbers, in their own vault. The Kipi extension fills each one only on the site
          it's saved for, or where your passkey says so. No agent reads a value unless you allow{" "}
          <a href="/account#connection-permissions">direct reads</a>.
        </p>
      </header>
      {secrets === undefined ? (
        <ListLoading label="Loading your secrets" />
      ) : secrets === null ? (
        <p className="empty">Your secrets load when you're online.</p>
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
            <NewSecret onSaved={saved} />
          ) : (
            <p className="more-secrets">
              <button type="button" onClick={() => setAdding(true)}>
                Save another secret
              </button>
            </p>
          )}
        </>
      )}
    </section>
  );
}
