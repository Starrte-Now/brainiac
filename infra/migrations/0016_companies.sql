-- Companies (apps/worker/src/companies.ts): who belongs to one and as what. A company's notes are in a record of its
-- own, whose "ownerId" in "bases" is "company:<id>", never a person. This table is the only list of members: the
-- record holds each one to the role the server found here on that request.
create table "companies" (
  "id" text primary key,
  "baseId" text not null unique references "bases" ("id"),
  "name" text not null,
  "createdAt" timestamptz not null default now()
);

create table "company_members" (
  "companyId" text not null references "companies" ("id") on delete cascade,
  "userId" text not null,
  "role" text not null check ("role" in ('owner', 'editor', 'viewer')),
  "joinedAt" timestamptz not null default now(),
  primary key ("companyId", "userId")
);
create index "company_members_userId" on "company_members" ("userId");

-- An invite is taken once, by whoever holds its link or signs in with its address. Only the link's hash is kept.
create table "company_invites" (
  "id" text primary key,
  "companyId" text not null references "companies" ("id") on delete cascade,
  "email" text not null,
  "role" text not null check ("role" in ('owner', 'editor', 'viewer')),
  "tokenHash" text not null unique,
  "invitedBy" text not null,
  "expiresAt" timestamptz not null
);
create unique index "company_invites_email" on "company_invites" ("companyId", lower("email"));
create index "company_invites_to" on "company_invites" (lower("email"));

-- Invites emailed in the last day, so nobody can use Kipi to mail strangers. Older rows go with the next invite.
create table "invite_emails" (
  "userId" text not null,
  "email" text not null,
  "sentAt" timestamptz not null,
  primary key ("userId", "email")
);
create index "invite_emails_email" on "invite_emails" ("email");
create index "invite_emails_sentAt" on "invite_emails" ("sentAt");
