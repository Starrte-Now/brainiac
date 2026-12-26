import { Link } from "@tanstack/react-router";

import { ROLE_NAMES, useCompanies } from "../companies.ts";
import { reachable, useRecord } from "../record.ts";

/** The person's companies in the bar, beside their own record. */
export function CompanyPlaces() {
  const { status } = useRecord();
  const listed = useCompanies(reachable(status));
  return listed?.companies.slice(0, 2).map(({ id, name }) => (
    <Link key={id} to="/c/$companyId" params={{ companyId: id }} className="company-place">
      {name}
    </Link>
  ));
}

/** The person's companies, under their own folders and never among them. */
export function CompanySide({ onOpen }: { readonly onOpen: () => void }) {
  const { status } = useRecord();
  const listed = useCompanies(reachable(status));
  // Its place is kept while it loads: anything that grew here would move the folders under a finger.
  return (
    <nav className="companies" aria-label="Companies">
      <h2>Companies</h2>
      <ul>
        {listed?.invites.map((invite) => (
          <li key={invite.id}>
            <Link to="/join" search={{ invite: invite.id }} onClick={onOpen} className="invited">
              <span>{invite.company}</span>
              <small>invited</small>
            </Link>
          </li>
        ))}
        {listed?.companies.map(({ id, name, role }) => (
          <li key={id}>
            <Link to="/c/$companyId" params={{ companyId: id }} onClick={onOpen}>
              <span>{name}</span>
              <small>{ROLE_NAMES[role].label.toLowerCase()}</small>
            </Link>
          </li>
        ))}
        <li>
          <Link to="/companies/new" onClick={onOpen}>
            <span>Start a company</span>
          </Link>
        </li>
      </ul>
    </nav>
  );
}
