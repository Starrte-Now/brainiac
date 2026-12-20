export interface Auth {
  fresh(): Promise<void>;
  passkey(action?: string): Promise<boolean>;
}

declare global {
  var kipiAuth: Auth | undefined;
}
