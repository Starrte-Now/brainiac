-- One approval passkey check for one exact change (apps/worker/src/auth/approval-passkeys.ts, contract §4). The
-- challenge is handed to a signed-in session for a change it names on one record: a plan's hash, a review's nonce or
-- the record's challenge for a secret or a file. Once the session's passkey signs it, the request that names that
-- change on that record takes the row, and only one request ever can.
create table "passkey_approvals" ("challenge" text primary key, "sessionId" text not null, "userId" text not null, "baseId" text not null, "action" text not null, "challengeAt" timestamptz not null, "answeredAt" timestamptz, "checkedAt" timestamptz, "checkedWith" text);

create index "passkey_approvals_action" on "passkey_approvals" ("sessionId", "action");

-- Rows nobody used are pruned by when they were handed out.
create index "passkey_approvals_challengeAt" on "passkey_approvals" ("challengeAt");
