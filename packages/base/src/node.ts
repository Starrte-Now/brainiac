import type { DatabaseSync } from "node:sqlite";

import type { Sql, SqlValue } from "./sql.ts";

export function nodeSql(db: DatabaseSync): Sql {
  const statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  let depth = 0;
  return {
    all: <Row>(query: string, ...params: Array<SqlValue>) => {
      let statement = statements.get(query);
      if (!statement) statements.set(query, (statement = db.prepare(query)));
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- caller names the SQL row shape
      return statement.all(...params) as Array<Row>;
    },
    transaction: (fn) => {
      const name = `t${depth++}`;
      db.exec(`SAVEPOINT ${name}`);
      try {
        const result = fn();
        db.exec(`RELEASE ${name}`);
        return result;
      } catch (error) {
        db.exec(`ROLLBACK TO ${name}`);
        db.exec(`RELEASE ${name}`);
        throw error;
      } finally {
        depth--;
      }
    },
  };
}
