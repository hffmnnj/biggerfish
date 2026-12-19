import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadKeys } from "../src/keys.ts";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp("/var/tmp/james/opencode/biggerfish-keys-");
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe("key loading", () => {
  test("loads owner-only regular files and never includes values in metadata", async () => {
    const dir = await tempDir();
    const tinyfish = join(dir, "tinyfish.key");
    const openrouter = join(dir, "openrouter.key");
    await writeFile(tinyfish, "  tf-file-secret\n", { mode: 0o600 });
    await writeFile(openrouter, "sk-or-v1-file-secret\n", { mode: 0o600 });
    const keys = await loadKeys({ tinyfish, openrouter }, {});
    expect(keys.tinyfish).toBe("tf-file-secret");
    expect(keys.openrouter).toBe("sk-or-v1-file-secret");
    expect(keys.tinyfishSource).toBe("file");
    expect(keys.openrouterSource).toBe("file");
  });

  test("falls back to environment variables only when files are missing", async () => {
    const dir = await tempDir();
    const files = { tinyfish: join(dir, "missing-tinyfish.key"), openrouter: join(dir, "missing-openrouter.key") };
    const keys = await loadKeys(files, { TINYFISH_API_KEY: "tf-env-secret", OPENROUTER_API_KEY: "sk-or-v1-env-secret" });
    expect(keys).toEqual({
      tinyfish: "tf-env-secret",
      openrouter: "sk-or-v1-env-secret",
      tinyfishSource: "env",
      openrouterSource: "env",
    });
  });

  test("rejects insecure, invalid, oversized, symlinked and malformed files without using env fallback", async () => {
    const dir = await tempDir();
    const env = { TINYFISH_API_KEY: "tf-env-secret", OPENROUTER_API_KEY: "sk-or-v1-env-secret" };
    const openrouter = join(dir, "openrouter.key");
    await writeFile(openrouter, "sk-or-v1-file-secret", { mode: 0o600 });

    const groupReadable = join(dir, "tinyfish-group.key");
    await writeFile(groupReadable, "tf-secret", { mode: 0o600 });
    await chmod(groupReadable, 0o640);
    expect((await loadKeys({ tinyfish: groupReadable, openrouter }, env)).tinyfish).toBeUndefined();

    const badFormat = join(dir, "tinyfish-bad.key");
    await writeFile(badFormat, "tf secret with spaces", { mode: 0o600 });
    expect((await loadKeys({ tinyfish: badFormat, openrouter }, env)).tinyfish).toBeUndefined();

    const oversized = join(dir, "tinyfish-large.key");
    await writeFile(oversized, "x".repeat(1025), { mode: 0o600 });
    expect((await loadKeys({ tinyfish: oversized, openrouter }, env)).tinyfish).toBeUndefined();

    const target = join(dir, "target.key");
    await writeFile(target, "tf-target-secret", { mode: 0o600 });
    const linked = join(dir, "tinyfish-link.key");
    await symlink(target, linked);
    expect((await loadKeys({ tinyfish: linked, openrouter }, env)).tinyfish).toBeUndefined();

    const badOpenRouter = join(dir, "openrouter-bad.key");
    await writeFile(badOpenRouter, "not-an-openrouter-key", { mode: 0o600 });
    const loaded = await loadKeys({ tinyfish: join(dir, "missing.key"), openrouter: badOpenRouter }, env);
    expect(loaded.openrouter).toBeUndefined();
    expect(loaded.openrouterSource).toBeNull();
    expect(loaded.tinyfish).toBe("tf-env-secret");
  });

  test("uses secure file values over environment values", async () => {
    const dir = await tempDir();
    const tinyfish = join(dir, "tinyfish.key");
    const openrouter = join(dir, "openrouter.key");
    await mkdir(dir, { recursive: true });
    await writeFile(tinyfish, "tf-file", { mode: 0o600 });
    await writeFile(openrouter, "sk-or-v1-file", { mode: 0o600 });
    const keys = await loadKeys({ tinyfish, openrouter }, {
      TINYFISH_API_KEY: "tf-env",
      OPENROUTER_API_KEY: "sk-or-v1-env",
    });
    expect(keys.tinyfish).toBe("tf-file");
    expect(keys.openrouter).toBe("sk-or-v1-file");
  });
});
