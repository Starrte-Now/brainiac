-- "Help improve search" (docs/operations/telemetry.md): redacted samples of each record's searches, on unless the
-- person turns it off. "searchSharing" is the record's sharing revision while it's on and null while it's off, so a
-- sample made before they turned it off is never kept. Every record starts on, at revision 0, as its Durable Object does.
alter table "bases" add "searchSharing" integer default 0;

create table "search_samples" (
  "id" bigint generated always as identity primary key,
  "baseId" text not null references "bases" ("id") on delete cascade,
  "createdAt" timestamptz not null default now(),
  "sample" jsonb not null
);
create index "search_samples_baseId" on "search_samples" ("baseId");
create index "search_samples_createdAt" on "search_samples" ("createdAt");
