import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";

// Local normal runtime only. Restarts this project's API/worker; never calls inference.
const base = process.env.GATEWAY_SMOKE_URL ?? "http://127.0.0.1:8080";
async function check() {
  for (const [path, status] of [
    ["/health", 200],
    ["/v1/no-such-route", 404],
    ["/api/admin/customers", 401],
  ]) {
    const response = await fetch(base + path, {
      signal: AbortSignal.timeout(2000),
    });
    assert.equal(response.status, status, path);
    assert(
      response.headers.get("content-type")?.includes("application/json"),
      path,
    );
    await response.json();
  }
}
await check();
const restart = spawnSync(
  "rtk",
  ["docker", "compose", "restart", "api", "worker"],
  { stdio: "pipe", encoding: "utf8" },
);
assert.equal(restart.status, 0, "Compose restart failed");
let last;
for (let attempt = 0; attempt < 30; attempt++) {
  try {
    await check();
    console.log(
      "Normal runtime recovers after API/worker restart; API errors stay JSON: OK",
    );
    process.exit(0);
  } catch (error) {
    last = error;
  }
  await setTimeout(1000);
}
throw last;
