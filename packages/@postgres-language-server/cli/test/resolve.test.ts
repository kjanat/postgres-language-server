import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import pkg from "#pkg";

const FACADE = dirname(Bun.fileURLToPath(import.meta.resolve("#pkg")));
const EXE = process.platform === "win32" ? ".exe" : "";
const ARCH = process.arch === "arm64" ? "aarch64" : "x86_64";
const PKG = pkg.name;

// Node, not `process.execPath`: under `bun test` that is bun, which
// auto-installs missing packages from npm — a platform package would resolve
// even in the cases that exist to prove it does not. The published bin runs
// under node anyway, via its shebang.
const NODE = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf-8" }).stdout.trim();
const NODE_VERSION = spawnSync("node", ["--version"], { encoding: "utf-8" }).stdout.trim();

/** The platform package suffix this host's binary is published under. */
function hostTarget(): string {
  switch (process.platform) {
    case "win32":
      return "windows-msvc";
    case "darwin":
      return "apple-darwin";
    case "linux":
      return "linux-gnu";
    default:
      throw new Error(`No platform package is published for ${process.platform}`);
  }
}

const HOST_TARGET = hostTarget();

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Throwaway install tree for the current test. */
let root: string;

/**
 * Create a platform package in the tree, optionally with a runnable binary.
 *
 * Node itself stands in for the CLI: a real executable on every OS that says
 * something identifiable when spawned. Hard-linked, since the runtime is ~100MB.
 */
function install(target: string, { withBinary = false } = {}): void {
  const name = `${PKG}-${target}`;
  const dir = join(root, "node_modules", ...name.split("/"));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "0.0.0" }));

  if (!withBinary) return;
  const binary = join(dir, `postgres-language-server${EXE}`);
  try {
    fs.linkSync(NODE, binary);
  } catch {
    fs.copyFileSync(NODE, binary);
  }
}

/** Run the wrapper against the tree. */
function run({
  args = [],
  env = {},
}: { args?: string[]; env?: Record<string, string> } = {}): RunResult {
  const wrapper = join(root, "bin", "postgres-language-server.cjs");
  // Strip the wrapper's own env knobs from the inherited environment (CI sets
  // PGLS_BINARY job-wide); only explicit per-test overrides may set them.
  const spawnEnv = { ...process.env };
  delete spawnEnv.PGLS_BINARY;
  delete spawnEnv.PGLS_LIBC;
  const result = spawnSync(NODE, [wrapper, ...args], {
    encoding: "utf-8",
    env: { ...spawnEnv, ...env },
  });

  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

describe("postgres-language-server binary resolution", () => {
  beforeEach(() => {
    root = fs.mkdtempSync(join(tmpdir(), "pgls-resolve-"));
    fs.mkdirSync(join(root, "bin"), { recursive: true });
    fs.copyFileSync(join(FACADE, "package.json"), join(root, "package.json"));
    fs.copyFileSync(
      join(FACADE, "bin", "postgres-language-server.cjs"),
      join(root, "bin", "postgres-language-server.cjs"),
    );
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("spawns the binary from this host's platform package", () => {
    install(`${ARCH}-${HOST_TARGET}`, { withBinary: true });

    const { status, stdout } = run({ args: ["--version"] });

    expect(status).toBe(0);
    expect(stdout).toContain(NODE_VERSION);
  });

  it("prefers PGLS_BINARY over the platform packages", () => {
    install(`${ARCH}-${HOST_TARGET}`, { withBinary: true });

    const { status, stdout } = run({ args: ["--version"], env: { PGLS_BINARY: NODE } });

    expect(status).toBe(0);
    expect(stdout).toContain(NODE_VERSION);
  });

  it("names the platform package that is not installed", () => {
    const { status, stderr } = run();

    expect(status).toBe(1);
    expect(stderr).toContain(`${PKG}-${ARCH}-${HOST_TARGET}: not installed`);
    expect(stderr).toContain("optionalDependencies");
  });

  it("distinguishes a present package from a present binary", () => {
    install(`${ARCH}-${HOST_TARGET}`);

    const { status, stderr } = run();

    expect(status).toBe(1);
    expect(stderr).toContain(`installed, but postgres-language-server${EXE} is missing at`);
  });

  it.skipIf(process.platform !== "linux")(
    "refuses the glibc build on a musl host and names the musl package",
    () => {
      install(`${ARCH}-linux-gnu`, { withBinary: true });

      const { status, stderr } = run({ env: { PGLS_LIBC: "musl" } });

      expect(status).toBe(1);
      expect(stderr).toContain("Detected libc: musl");
      expect(stderr).toContain(`${PKG}-${ARCH}-linux-gnu is installed`);
      expect(stderr).toContain(`${PKG}-${ARCH}-linux-musl`);
    },
  );
});
