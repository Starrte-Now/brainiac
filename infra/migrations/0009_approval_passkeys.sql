-- Brainiac's own passkeys for approvals (apps/worker/src/auth/approval-passkeys.ts, contract §4). Clerk's passkeys
-- sign people in, but Clerk counts one as a first factor, like an email code, so its session token can't say a
-- passkey was checked. The Worker checks a WebAuthn signature itself, against the public keys kept here; their wait
-- stays in "passkey_waits", by credential id.

create table "approval_passkeys" ("credentialId" text primary key, "userId" text not null, "publicKey" text not null, "counter" bigint not null default 0, "transports" text not null default '', "createdAt" timestamptz not null default now());

create index "approval_passkeys_userId" on "approval_passkeys" ("userId");

-- Each signed-in session's passkey ceremony: the challenge it was last given (used once, within five minutes), and
-- when it last checked one of the person's approval passkeys, and which.
create table "passkey_checks" ("sessionId" text primary key, "userId" text not null, "challenge" text, "challengeAt" timestamptz, "checkedAt" timestamptz, "checkedWith" text);

-- Sessions long done are pruned by their latest ceremony as new ones come.
create index "passkey_checks_last" on "passkey_checks" (greatest("checkedAt", "challengeAt"));

-- The waits so far were Clerk passkeys', which no longer approve; a passkey copying one of their ids must not inherit
-- one that's over. Each approval passkey starts its own when it's added.
delete from "passkey_waits";
