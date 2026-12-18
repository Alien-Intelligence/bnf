/**
 * One transaction on one client of the pool. The caller always sees why `work`
 * failed: when ROLLBACK fails too, the thrown error names both and carries the
 * first as its cause. The connection is then in an unknown state, so it is
 * destroyed on release instead of returned to the pool.
 */
import type { Pool, PoolClient } from "pg";

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

export async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    try {
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (e) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        broken = asError(rollbackError);
        throw new Error(`${asError(e).message} (and ROLLBACK failed: ${broken.message})`, { cause: e });
      }
      throw e;
    }
  } finally {
    client.release(broken);
  }
}
