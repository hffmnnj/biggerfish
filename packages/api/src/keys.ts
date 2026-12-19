import { constants } from "node:fs";
import { open } from "node:fs/promises";

export interface LoadedKeys {
  tinyfish?: string;
  openrouter?: string;
  tinyfishSource: "file" | "env" | null;
  openrouterSource: "file" | "env" | null;
}

type ReadResult = { status: "ok"; value: string } | { status: "missing" } | { status: "invalid" };

function validTinyfish(value: string | undefined): string | undefined {
  const key = value?.trim();
  return key && key.length <= 512 && /^[\x21-\x7e]+$/.test(key) ? key : undefined;
}

function validOpenRouter(value: string | undefined): string | undefined {
  const key = value?.trim();
  return key && key.length <= 512 && /^sk-or-v1-[A-Za-z0-9_-]+$/.test(key) ? key : undefined;
}

async function readOwnerOnlyFile(path: string, validate: (value: string | undefined) => string | undefined): Promise<ReadResult> {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 || (stat.mode & 0o077) !== 0 ||
        (process.getuid && stat.uid !== process.getuid())) return { status: "invalid" };
    const bytes = Buffer.alloc(1025);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== stat.size) return { status: "invalid" };
    const value = validate(bytes.subarray(0, bytesRead).toString("utf8"));
    return value ? { status: "ok", value } : { status: "invalid" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    return { status: "invalid" };
  } finally {
    await file?.close().catch(() => {});
  }
}

export async function loadKeys(files: { tinyfish: string; openrouter: string }, env: NodeJS.ProcessEnv = process.env): Promise<LoadedKeys> {
  const tinyfishFile = await readOwnerOnlyFile(files.tinyfish, validTinyfish);
  const openrouterFile = await readOwnerOnlyFile(files.openrouter, validOpenRouter);
  const tinyfishEnv = tinyfishFile.status === "missing" ? validTinyfish(env.TINYFISH_API_KEY) : undefined;
  const openrouterEnv = openrouterFile.status === "missing" ? validOpenRouter(env.OPENROUTER_API_KEY) : undefined;
  const tinyfish = tinyfishFile.status === "ok" ? tinyfishFile.value : tinyfishEnv;
  const openrouter = openrouterFile.status === "ok" ? openrouterFile.value : openrouterEnv;
  return {
    tinyfish,
    openrouter,
    tinyfishSource: tinyfishFile.status === "ok" ? "file" : tinyfishEnv ? "env" : null,
    openrouterSource: openrouterFile.status === "ok" ? "file" : openrouterEnv ? "env" : null,
  };
}
