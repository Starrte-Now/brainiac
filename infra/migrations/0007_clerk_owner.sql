-- Clerk signs people in (apps/worker/src/auth/identity.ts), so a record's owner is a Clerk user id (or a dev
-- session's fixture account), no longer a row of Better Auth's "user" table. The link to that table goes; the
-- tables themselves stay for now, unread, so nothing a person had is destroyed by this migration.

alter table "bases" drop constraint "bases_ownerId_fkey";
