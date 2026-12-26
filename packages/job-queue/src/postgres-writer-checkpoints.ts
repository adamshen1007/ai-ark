import type { PoolClient } from "pg";

// Keep catalog verification on the raw connection so the guard cannot recursively
// intercept its own catalog reads. Every successful transaction statement gets
// a pre/post check; COMMIT gets its final check before PostgreSQL commits.
export function guardedWriterClient(
  client: PoolClient,
  checkpoint: () => Promise<void>,
): PoolClient {
  let inTransaction = false;
  let tail: Promise<void> = Promise.resolve();
  return new Proxy(client, {
    get(target, key, receiver): unknown {
      if (key !== "query") {
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      }
      const run = async (args: unknown[]): Promise<unknown> => {
        const first = args[0];
        const sql =
          typeof first === "string"
            ? first
            : typeof first === "object" && first !== null && "text" in first
              ? String(first.text)
              : "";
        const trimmed = sql.trimStart();
        const verb = trimmed
          .matchAll(/^([A-Za-z]+)/gu)
          .next()
          .value?.[1]?.toUpperCase();
        const begin = verb === "BEGIN";
        const rollbackToSavepoint =
          verb === "ROLLBACK" && /^ROLLBACK\s+(?:WORK\s+|TRANSACTION\s+)?TO\b/iu.test(trimmed);
        const fullRollback = verb === "ROLLBACK" && !rollbackToSavepoint;
        const finish = verb === "COMMIT" || fullRollback;
        const needsCheck = inTransaction && !fullRollback;
        if (needsCheck) await checkpoint();
        const query = Reflect.get(target, "query") as (...queryArgs: unknown[]) => Promise<unknown>;
        const result: unknown = await Reflect.apply(query, target, args);
        if (begin) inTransaction = true;
        if (needsCheck && !finish) await checkpoint();
        if (finish) inTransaction = false;
        return result;
      };
      return (...args: unknown[]): Promise<unknown> => {
        const pending = tail.then(() => run(args));
        tail = pending.then(
          () => undefined,
          () => undefined,
        );
        return pending;
      };
    },
  });
}
