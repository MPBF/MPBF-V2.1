import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, test } from "@jest/globals";

const tsxCli = resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");

function runIsolationScript(scriptPath: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.DATABASE_URL;
  delete env.PGHOST;
  delete env.PGPORT;
  delete env.PGUSER;
  delete env.PGPASSWORD;
  delete env.PGDATABASE;

  return spawnSync(process.execPath, [tsxCli, resolve(process.cwd(), scriptPath)], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
  });
}

describe("Environment isolation and database runtime config scripts", () => {
  test("scripts/test-environment-isolation.ts passes without a live database", () => {
    const result = runIsolationScript("scripts/test-environment-isolation.ts");
    if (result.status !== 0) {
      throw new Error(
        `scripts/test-environment-isolation.ts failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`,
      );
    }
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Verified \d+ environment isolation checks/);
  });

  test("scripts/test-database-runtime-config.ts passes without a live database", () => {
    const result = runIsolationScript("scripts/test-database-runtime-config.ts");
    if (result.status !== 0) {
      throw new Error(
        `scripts/test-database-runtime-config.ts failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`,
      );
    }
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Verified \d+ runtime database configuration checks/);
  });
});
