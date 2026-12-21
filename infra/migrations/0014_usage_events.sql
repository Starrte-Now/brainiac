-- "Help improve Kipi" (contract §5): what the person's site and agents did and where they got stuck, on unless the
-- person turns it off. The switch lives here and nowhere else, so every write checks the one row it depends on.
alter table "bases" add "usageSharing" boolean not null default true;

create table "usage_events" (
  "id" bigint generated always as identity primary key,
  "baseId" text not null references "bases" ("id") on delete cascade,
  "createdAt" timestamptz not null default now(),
  -- Who it came from: the site in a browser, an agent's call or report, or a message the person wrote to the team.
  "source" text not null check ("source" in ('site', 'agent', 'person')),
  "name" text not null,
  -- One browser tab, or one connection's short hash, so its events read in order.
  "session" text,
  "data" jsonb not null
);
create index "usage_events_baseId" on "usage_events" ("baseId", "createdAt");
create index "usage_events_createdAt" on "usage_events" ("createdAt");
