// A BLOB binds as a Uint8Array on both engines, but reads back as an ArrayBuffer from the DO and a Uint8Array
// from Bun, so a row type that selects one says `ArrayBuffer | Uint8Array`.
export type SqlValue = string | number | null | Uint8Array;

export interface Sql {
  all<Row>(query: string, ...params: Array<SqlValue>): Array<Row>;
  transaction<T>(fn: () => T): T;
}

export interface DurableObjectSql {
  readonly sql: { exec(query: string, ...bindings: Array<SqlValue>): { toArray(): Array<unknown> } };
  transactionSync<T>(fn: () => T): T;
}

export const doSql = (storage: DurableObjectSql): Sql => ({
  // DO SQLite rejects BEGIN and COMMIT; transactionSync is its transaction.
  all: <Row>(query: string, ...params: Array<SqlValue>) =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- caller names the SQL row shape
    storage.sql.exec(query, ...params).toArray() as Array<Row>,
  transaction: (fn) => storage.transactionSync(fn),
});

declare const written: unique symbol;
export type Json<T> = string & { readonly [written]: T };

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the brand names the type JSON.stringify was given
export const toJson = <T>(value: T) => JSON.stringify(value) as Json<T>;
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a Json<T> column holds only what toJson wrote
export const fromJson = <T>(text: Json<T>) => JSON.parse(text) as T;
