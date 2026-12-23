-- Each change to a company's members gets the next number, and a member's row says which change it is from. The
-- company's record keeps the last it saw for each person, so it can refuse a request that read the list before they
-- were removed or lowered (packages/base/src/company.ts `takeSeat`).
alter table "companies" add "rev" integer not null default 1;
alter table "company_members" add "rev" integer not null default 1;
