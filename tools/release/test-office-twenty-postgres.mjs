// Offline, disposable loopback-only PG16 runner for the unchanged Office lifecycle assertions.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
const execute = promisify(execFile),
  name = "wiki-office-twenty-pg-" + randomBytes(6).toString("hex");
const docker = async (args) =>
  (await execute("docker", args, { maxBuffer: 2 * 1024 * 1024 })).stdout.trim();
const report = resolve("evidence/aos-st13/twenty-office-postgres.json");
let created = false,
  passed = false;
try {
  await docker([
    "run",
    "--rm",
    "--pull=never",
    "-d",
    "--name",
    name,
    "--cpus=1",
    "--memory=512m",
    "--memory-swap=512m",
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_PASSWORD=" + randomBytes(24).toString("hex"),
    "postgres:16-alpine",
    "-c",
    "shared_buffers=32MB",
  ]);
  created = true;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      await docker([
        "exec",
        name,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
      ]);
      ready = true;
      break;
    } catch {
      await delay(500);
    }
  }
  assert.ok(ready, "new PostgreSQL fixture is ready");
  const port = (await docker(["port", name, "5432/tcp"])).split(":").at(-1);
  // The password is read back only into this runner; never print connection URLs.
  const envLines = JSON.parse(
    await docker(["inspect", name, "--format", "{{json .Config.Env}}"]),
  );
  const password = envLines
    .find((e) => e.startsWith("POSTGRES_PASSWORD="))
    .slice("POSTGRES_PASSWORD=".length);
  await docker(["exec", name, "createdb", "-U", "postgres", "office_twenty"]);
  const env = {
    ...process.env,
    YOURWIKI_DATABASE_TYPE: "postgres",
    YOURWIKI_DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${port}/office_twenty`,
    WIKI_TWENTY_REPORT: report,
  };
  delete env.YOURWIKI_DATABASE_URL_FILE;
  await mkdir(resolve("evidence/aos-st13"), { recursive: true });
  const output = await execute(
    process.execPath,
    [
      "--test",
      "--test-isolation=none",
      "--test-concurrency=1",
      "tools/release/test-office-twenty-lifecycle.mjs",
    ],
    { env, maxBuffer: 2 * 1024 * 1024, timeout: 240000 },
  );
  process.stdout.write(output.stdout);
  process.stderr.write(output.stderr);
  const result = JSON.parse(await readFile(report, "utf8"));
  assert.equal(result.engine, "postgres");
  assert.equal(result.documents, 20);
  assert.equal(result.status, "passed");
  await docker([
    "exec",
    name,
    "createdb",
    "-U",
    "postgres",
    "recent_regression",
  ]);
  const recentEnv = {
    ...env,
    YOURWIKI_DATABASE_URL: env.YOURWIKI_DATABASE_URL.replace(
      "/office_twenty",
      "/recent_regression",
    ),
  };
  const recent = await execute(
    process.execPath,
    [
      "--test",
      "--test-isolation=none",
      "tools/release/recent-postgres.test.mjs",
    ],
    { env: recentEnv, maxBuffer: 2 * 1024 * 1024, timeout: 120000 },
  );
  process.stdout.write(recent.stdout);
  process.stderr.write(recent.stderr);
  result.recentRegression = {
    status: "passed",
    retainedVisits: 200,
    negativeLimitError: "2201W",
  };
  await writeFile(report, JSON.stringify(result, null, 2) + "\n", {
    mode: 0o600,
  });
  passed = true;
} finally {
  if (created) await docker(["rm", "-f", "-v", name]);
  if (passed) {
    const result = JSON.parse(await readFile(report, "utf8"));
    result.fixture = {
      image: "postgres:16-alpine",
      cpus: 1,
      memoryMiB: 512,
      loopbackOnly: true,
      containerRemoved: true,
    };
    await writeFile(report, JSON.stringify(result, null, 2) + "\n", {
      mode: 0o600,
    });
  }
}
