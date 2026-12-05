-- A first approval may be a registration. Older challenges are assertions.
alter table "passkey_approvals" add "ceremony" text not null default 'check' check ("ceremony" in ('add', 'check'));

-- Sign-in challenges are sealed in the browser's cookie. Only verified answers write here, once.
create table "passkey_sign_ins" ("challenge" text primary key, "expiresAt" timestamptz not null);
create index "passkey_sign_ins_expiresAt" on "passkey_sign_ins" ("expiresAt");
