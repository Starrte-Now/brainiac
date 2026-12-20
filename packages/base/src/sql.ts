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
    storage.sql.exec(query, ...params).toArray() as Array<Row>,
  transaction: (fn) => storage.transactionSync(fn),
});
