import { afterAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const binPath = Bun.fileURLToPath(import.meta.resolve("#server"));

// Run from a temp dir so the repo's own config cannot leak into the test.
const workdir = fs.mkdtempSync(join(tmpdir(), "pgt-bin-"));
fs.copyFileSync(join(import.meta.dirname, "test.sql"), join(workdir, "test.sql"));
afterAll(() => fs.rmSync(workdir, { recursive: true, force: true }));

function runBin(...args: string[]) {
  const { exitCode, stdout, stderr } = Bun.spawnSync(["node", binPath, ...args], { cwd: workdir });
  return { code: exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
}

// The bin only works where a platform package is installed (post-packaging
// or CI); resolution itself is covered by the cli package's resolve.test.ts.
const available = runBin("--version").code === 0;
if (!available && process.env.CI) {
  throw new Error(
    "no runnable binary in CI; install a platform package or set the binary env override",
  );
}

describe.skipIf(!available)("postgrestools bin", () => {
  it("should check a SQL file successfully", () => {
    const result = runBin("check", "--disable-db", "test.sql");

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("should fail when file doesn't exist", () => {
    const result = runBin("check", "nonexistent.sql");

    expect(result.code).not.toBe(0);
  });
});
