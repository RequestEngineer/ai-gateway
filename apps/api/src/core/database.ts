import {
  Pool,
  type PoolClient,
  type QueryResult,
  type QueryResultRow,
} from "pg";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface SqlClient {
  query<T extends QueryResultRow = any>(
    sql: string,
    parameters?: any[],
  ): Promise<QueryResult<T>>;
}

export class Database implements SqlClient {
  private readonly pool: Pool;
  constructor(
    url: string,
    readonly schema = "public",
  ) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
      throw new Error("Invalid database schema");
    this.pool = new Pool({
      connectionString: url,
      max: 12,
      options: `-c search_path=${schema}`,
      connectionTimeoutMillis: 10_000,
    });
  }
  async init() {
    await this.pool.query(`CREATE SCHEMA IF NOT EXISTS "${this.schema}"`);
    const sql = await readFile(join(__dirname, "schema.sql"), "utf8");
    await this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `gateway-migrate-${this.schema}`,
      ]);
      await client.query(sql);
    });
  }
  query<T extends QueryResultRow = any>(
    sql: string,
    parameters: any[] = [],
  ): Promise<QueryResult<T>> {
    return this.pool.query<T>(sql, parameters);
  }
  async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  async close() {
    await this.pool.end();
  }
}
