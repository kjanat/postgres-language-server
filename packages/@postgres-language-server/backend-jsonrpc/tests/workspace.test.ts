import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { createWorkspaceWithBinary } from "#index";

const repoRoot = join(import.meta.dir, "../../../..");
const command = join(
  repoRoot,
  `target/release/postgres-language-server${process.platform === "win32" ? ".exe" : ""}`,
);

// Integration test against the release binary; build it with `cargo build --release`.
// CI builds it in-job, so absence there is a broken pipeline, not a skip.
const available = existsSync(command);
if (!available && process.env.CI) {
  throw new Error(`${command} is missing; the CI job must build it before running tests`);
}

describe.skipIf(!available)("Workspace API", () => {
  it("should process remote requests", async () => {
    const workspace = await createWorkspaceWithBinary(command);
    workspace.registerProjectFolder({ setAsCurrentWorkspace: true });
    await workspace.openFile({
      path: {
        path: "test.sql",
        was_written: false,
        kind: ["Handleable"],
      },
      content: "select 1 from",
      version: 0,
    });

    const { diagnostics } = await workspace.pullFileDiagnostics({
      only: [],
      skip: [],
      max_diagnostics: 100,
      categories: [],
      path: {
        path: "test.sql",
        was_written: false,
        kind: ["Handleable"],
      },
    });

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].description).toBe("Invalid statement: syntax error at end of input");

    await workspace.closeFile({
      path: {
        path: "test.sql",
        was_written: false,
        kind: ["Handleable"],
      },
    });

    workspace.destroy();
  });
});
