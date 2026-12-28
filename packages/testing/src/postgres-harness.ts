import { randomBytes } from "node:crypto";

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Pool } from "pg";

const PORT_BINDING_TIMEOUT =
  "Timed out after 10000ms while waiting for container ports to be bound to the host";

export async function startPostgresContainerWithPortRetry(
  start: () => Promise<StartedPostgreSqlContainer>,
): Promise<StartedPostgreSqlContainer> {
  try {
    return await start();
  } catch (error) {
    if (!(error instanceof Error) || error.message !== PORT_BINDING_TIMEOUT) throw error;
    return start();
  }
}

export const M06_POSTGRES_ROLES = Object.freeze({
  apiGroup: "ai_ark_m06_api",
  identityReaderGroup: "ai_ark_m06_identity_reader",
  projectionGroup: "ai_ark_m06_projection",
  apiLogin: "ai_ark_m06_api_login",
  projectionLogin: "ai_ark_m06_projection_login",
} as const);

export interface PostgresHarnessMigrationEnvOptions {
  readonly schema?: string;
  readonly sentinel?: string;
  readonly databaseName?: string;
}

export class EphemeralPostgresHarness {
  public readonly m06ApiLoginRole = M06_POSTGRES_ROLES.apiLogin;
  public readonly m06ProjectionLoginRole = M06_POSTGRES_ROLES.projectionLogin;

  private container: StartedPostgreSqlContainer | undefined;
  private pool: Pool | undefined;
  private readonly loginPasswords = new Map<string, string>();
  private readonly runtimePools = new Map<string, Pool>();

  public async start(): Promise<Pool> {
    if (this.container || this.pool) throw new Error("POSTGRES_HARNESS_ALREADY_STARTED");
    this.container = await startPostgresContainerWithPortRetry(() =>
      new PostgreSqlContainer("postgres:17.6-alpine").start(),
    );
    try {
      this.pool = new Pool({ connectionString: this.container.getConnectionUri(), max: 4 });
      await this.pool.query("SELECT 1");
      await this.pool.query(
        "CREATE ROLE ai_ark_m04_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION",
      );
      await this.pool.query(
        "CREATE ROLE ai_ark_m01_m02_writer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION",
      );
      await this.pool.query(
        "CREATE ROLE ai_ark_m04_login LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION",
      );
      await this.pool.query(
        "CREATE ROLE ai_ark_m01_m02_login LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION",
      );
      await this.pool.query(
        "CREATE ROLE ai_ark_hostile_login LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION",
      );
      await this.pool.query(
        "CREATE ROLE ai_ark_m05_writer NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION",
      );
      await this.pool.query(
        "CREATE ROLE ai_ark_m05_login LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION",
      );
      await this.pool.query(
        `CREATE ROLE ${M06_POSTGRES_ROLES.apiGroup} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION`,
      );
      await this.pool.query(
        `CREATE ROLE ${M06_POSTGRES_ROLES.identityReaderGroup} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION`,
      );
      await this.pool.query(
        `CREATE ROLE ${M06_POSTGRES_ROLES.projectionGroup} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION`,
      );
      await this.pool.query(
        `CREATE ROLE ${M06_POSTGRES_ROLES.apiLogin} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION`,
      );
      await this.pool.query(
        `CREATE ROLE ${M06_POSTGRES_ROLES.projectionLogin} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION`,
      );
      for (const role of [
        "ai_ark_m04_login",
        "ai_ark_m01_m02_login",
        "ai_ark_m05_login",
        "ai_ark_hostile_login",
        M06_POSTGRES_ROLES.apiLogin,
        M06_POSTGRES_ROLES.projectionLogin,
      ]) {
        const password = randomBytes(24).toString("hex");
        this.loginPasswords.set(role, password);
        await this.pool.query(`ALTER ROLE ${role} PASSWORD '${password}'`);
      }
      await this.pool.query("GRANT ai_ark_m04_runtime TO ai_ark_m04_login WITH INHERIT TRUE");
      await this.pool.query(
        "GRANT ai_ark_m01_m02_writer TO ai_ark_m01_m02_login WITH INHERIT TRUE",
      );
      await this.pool.query("GRANT ai_ark_m05_writer TO ai_ark_m05_login WITH INHERIT TRUE");
      await this.pool.query(
        `GRANT ${M06_POSTGRES_ROLES.apiGroup} TO ${M06_POSTGRES_ROLES.apiLogin} WITH INHERIT TRUE`,
      );
      await this.pool.query(
        `GRANT ${M06_POSTGRES_ROLES.identityReaderGroup} TO ${M06_POSTGRES_ROLES.apiLogin} WITH INHERIT TRUE`,
      );
      await this.pool.query(
        `GRANT ${M06_POSTGRES_ROLES.projectionGroup} TO ${M06_POSTGRES_ROLES.projectionLogin} WITH INHERIT TRUE`,
      );
      return this.pool;
    } catch (error) {
      await this.stop().catch(() => undefined);
      throw error;
    }
  }

  public async stop(): Promise<void> {
    for (const runtimePool of this.runtimePools.values()) await runtimePool.end();
    this.runtimePools.clear();
    await this.pool?.end();
    await this.container?.stop();
    this.pool = undefined;
    this.container = undefined;
    this.loginPasswords.clear();
  }

  public connectionUri(): string {
    if (!this.container) throw new Error("POSTGRES_HARNESS_NOT_STARTED");
    return this.container.getConnectionUri();
  }

  public connectionUriForRole(role: string, databaseName?: string): string {
    const password = this.loginPasswords.get(role);
    if (password === undefined) throw new Error("POSTGRES_HARNESS_ROLE_INVALID");
    const uri = new URL(this.connectionUri());
    uri.username = role;
    uri.password = password;
    if (databaseName !== undefined) {
      if (!/^[a-z][a-z0-9_]*$/u.test(databaseName))
        throw new Error("POSTGRES_HARNESS_DATABASE_INVALID");
      uri.pathname = `/${databaseName}`;
    }
    return uri.toString();
  }

  public m06ApiRuntimeUri(databaseName?: string): string {
    return this.connectionUriForRole(this.m06ApiLoginRole, databaseName);
  }

  public m06ProjectionRuntimeUri(databaseName?: string): string {
    return this.connectionUriForRole(this.m06ProjectionLoginRole, databaseName);
  }

  public poolForRole(role: string): Pool {
    let pool = this.runtimePools.get(role);
    if (pool === undefined) {
      pool = new Pool({ connectionString: this.connectionUriForRole(role), max: 4 });
      this.runtimePools.set(role, pool);
    }
    return pool;
  }

  public poolForM06Api(): Pool {
    return this.poolForRole(this.m06ApiLoginRole);
  }

  public poolForM06Projection(): Pool {
    return this.poolForRole(this.m06ProjectionLoginRole);
  }

  public migrationEnv(options: PostgresHarnessMigrationEnvOptions = {}): Record<string, string> {
    const baseUrl = new URL(this.connectionUri());
    if (options.databaseName !== undefined) {
      if (!/^[a-z][a-z0-9_]*$/u.test(options.databaseName))
        throw new Error("POSTGRES_HARNESS_DATABASE_INVALID");
      baseUrl.pathname = `/${options.databaseName}`;
    }
    const env: Record<string, string> = {
      AI_ARK_DATABASE_URL: baseUrl.toString(),
      AI_ARK_DATABASE_ENVIRONMENT: "test",
      AI_ARK_DATABASE_ALLOWED_HOSTS: baseUrl.hostname,
      AI_ARK_DATABASE_SCHEMA: options.schema ?? "public",
      AI_ARK_M04_DATABASE_LOGIN_ROLE: "ai_ark_m04_login",
      AI_ARK_M01_M02_DATABASE_LOGIN_ROLE: "ai_ark_m01_m02_login",
      AI_ARK_M05_DATABASE_LOGIN_ROLE: "ai_ark_m05_login",
      AI_ARK_M04_DATABASE_RUNTIME_URL: this.connectionUriForRole(
        "ai_ark_m04_login",
        options.databaseName,
      ),
      AI_ARK_M01_M02_DATABASE_WRITER_URL: this.connectionUriForRole(
        "ai_ark_m01_m02_login",
        options.databaseName,
      ),
      AI_ARK_M05_DATABASE_RUNTIME_URL: this.connectionUriForRole(
        "ai_ark_m05_login",
        options.databaseName,
      ),
      AI_ARK_M06_API_DATABASE_LOGIN_ROLE: this.m06ApiLoginRole,
      AI_ARK_M06_API_DATABASE_RUNTIME_URL: this.m06ApiRuntimeUri(options.databaseName),
      AI_ARK_M06_PROJECTION_DATABASE_LOGIN_ROLE: this.m06ProjectionLoginRole,
      AI_ARK_M06_PROJECTION_DATABASE_RUNTIME_URL: this.m06ProjectionRuntimeUri(
        options.databaseName,
      ),
    };
    if (options.sentinel !== undefined) {
      env.AI_ARK_DATABASE_OWNERSHIP_SENTINEL = options.sentinel;
    }
    return env;
  }

  public async execInContainer(
    command: readonly string[],
  ): Promise<{ exitCode: number; output: string }> {
    if (!this.container) throw new Error("POSTGRES_HARNESS_NOT_STARTED");
    const execute = this.container.exec.bind(this.container);
    const result = await execute([...command]);
    return { exitCode: result.exitCode, output: result.output };
  }
}
