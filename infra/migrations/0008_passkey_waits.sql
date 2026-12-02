-- The wait on a new passkey (apps/worker/src/auth/passkeys.ts, contract §4). Clerk holds people's passkeys but
-- doesn't say when one was added, so each one is written here the first time Brainiac sees it, with when it may
-- approve: at once during the account's first hour, 72 hours later otherwise.

create table "passkey_waits" ("userId" text not null, "passkeyId" text not null, "approvesAt" timestamptz not null, primary key ("userId", "passkeyId"));
