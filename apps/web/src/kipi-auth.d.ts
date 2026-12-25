export interface SignedIn {
  readonly session: string;
  readonly user: string;
  readonly name: string;
  readonly email: string;
  readonly current: boolean;
}

export interface Auth {
  fresh(): Promise<void>;
  passkey(action?: string): Promise<boolean>;
  /** Everyone signed in on this browser, and whether another account can be added to them. */
  accounts(): Promise<{ readonly list: ReadonlyArray<SignedIn>; readonly canAdd: boolean }>;
  /** Opens another one's record. Every tab follows. */
  use(session: string): Promise<boolean>;
  /** Signs out of the open account alone, and answers where to go next. */
  leave(user?: string): Promise<string>;
}

declare global {
  var kipiAuth: Auth | undefined;
}
