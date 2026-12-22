-- Better Auth's tables (0001 and 0002) go: Clerk signs people in, and the one read left, handing a person the record
-- their old account owned, went with this file. This can't be undone, so it first stops if a live record still
-- waits for its owner; the deploy then fails with nothing dropped.

do $$
begin
  if exists (
    select 1 from "bases" b join "user" u on u."id" = b."ownerId"
    where b."deletedAt" is null and u."emailVerified"
  ) then
    raise exception 'A Better Auth account still owns a live record, so its tables were not dropped.';
  end if;
end $$;

drop table "oauthClientAssertion", "oauthConsent", "oauthAccessToken", "oauthRefreshToken", "oauthClientResource",
  "oauthResource", "oauthClient", "jwks", "passkey", "verification", "account", "session", "user";
