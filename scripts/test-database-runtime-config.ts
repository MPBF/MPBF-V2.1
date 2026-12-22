// Evaluate the real module with synthetic environment/filesystem/Pool objects.
// This test never reads .env, opens sockets, or imports application credentials.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const code = transformSync(readFileSync("server/db.ts", "utf8"), {
  loader:"ts", format:"cjs", target:"node20",
}).code;
let checks = 0;
function evaluate(env: Record<string,string>) {
  const connections: string[] = [];
  let reads = 0;
  class FakePool {
    constructor(options: {connectionString:string}) { connections.push(options.connectionString); }
    on() {}
  }
  const module = {exports:{}};
  const context = {
    module, exports:module.exports, process:{env:{...env}}, console:{log(){},warn(){},error(){}},
    setTimeout,
    require(name: string) {
      if (name === "node:fs") return {
        existsSync:() => true,
        readFileSync:() => { reads++; return "DATABASE_URL=postgres://fixture-dev.invalid/test\n"; },
      };
      if (name === "@neondatabase/serverless") return {Pool:FakePool,neonConfig:{}};
      if (name === "@shared/schema") return {};
      if (name === "drizzle-orm/neon-serverless") return {drizzle:() => ({})};
      if (name === "ws") return class FakeWebSocket {};
      throw new Error("Unapproved dependency in synthetic DB test");
    },
  };
  runInNewContext(code, context);
  return {connections, reads};
}
let result = evaluate({NODE_ENV:"production",DATABASE_URL:"postgres://fixture-prod.invalid/test"});
assert.deepEqual(result.connections, ["postgres://fixture-prod.invalid/test","postgres://fixture-prod.invalid/test"]);
assert.equal(result.reads, 0); checks+=2;
assert.throws(() => evaluate({NODE_ENV:"production"}), /DATABASE_URL/); checks++;
result = evaluate({NODE_ENV:"development"});
assert.equal(result.reads, 1);
assert.deepEqual(result.connections, ["postgres://fixture-dev.invalid/test","postgres://fixture-dev.invalid/test"]); checks+=2;
result = evaluate({NODE_ENV:"development",DATABASE_URL:"postgres://fixture-runtime.invalid/test"});
assert.deepEqual(result.connections, ["postgres://fixture-runtime.invalid/test","postgres://fixture-runtime.invalid/test"]); checks++;
console.log(`Verified ${checks} runtime database configuration checks without database connections or secret access.`);
