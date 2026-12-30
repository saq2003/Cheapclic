/**
 * Node-only helpers for @cheapclic/advanced.
 * Kept out of the browser-safe root barrel so frontend bundles never pull in node:fs.
 */
import path from "node:path";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { JsonFileKv } from "./integrations/persistence.ts";

function isErrnoCode(err: unknown, code: string): boolean {
  return Boolean(err && typeof err === "object" && (err as { code?: unknown }).code === code);
}

function assertSafeRelativePath(relPath: string): string {
  if (typeof relPath !== "string" || relPath.trim().length === 0) {
    throw new Error("storage path must be a non-empty string");
  }
  if (relPath.includes("\0")) throw new Error("storage path cannot contain null bytes");
  if (/^[a-zA-Z]:/.test(relPath) || relPath.startsWith("\\\\") || path.isAbsolute(relPath)) {
    throw new Error("storage path must be relative to baseDir");
  }
  const segments = relPath.split(/[\\/]+/);
  if (segments.some((s) => s === "..")) {
    throw new Error("storage path traversal is forbidden");
  }
  return relPath;
}

async function assertInsideBaseDir(targetPath: string, realBaseDir: string): Promise<void> {
  const rel = path.relative(realBaseDir, targetPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("resolved storage path escapes baseDir");
  }
}

async function checkNotSymlinkAndResolveParent(fullPath: string, baseDir: string): Promise<string> {
  const realBaseDir = await fs.realpath(baseDir);
  const parentDir = path.dirname(fullPath);
  await fs.mkdir(parentDir, { recursive: true });
  const realParent = await fs.realpath(parentDir);
  await assertInsideBaseDir(realParent, realBaseDir);

  try {
    const stat = await fs.lstat(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error("symlinks are forbidden for kv storage files");
    }
    const realTarget = await fs.realpath(fullPath);
    await assertInsideBaseDir(realTarget, realBaseDir);
  } catch (err) {
    if (!isErrnoCode(err, "ENOENT")) throw err;
  }
  return path.join(realParent, path.basename(fullPath));
}

export async function nodeJsonFileKv(relPath: string, baseDir: string = process.cwd()): Promise<JsonFileKv> {
  const cleanRel = assertSafeRelativePath(relPath);
  if (typeof baseDir !== "string" || !baseDir.trim()) {
    throw new Error("baseDir must be a non-empty string");
  }
  const resolvedBase = path.resolve(baseDir);
  await fs.mkdir(resolvedBase, { recursive: true });
  const realBaseDir = await fs.realpath(resolvedBase);
  const candidate = path.resolve(realBaseDir, cleanRel);
  await assertInsideBaseDir(candidate, realBaseDir);

  return new JsonFileKv(candidate, {
    read: async (p) => {
      const safePath = await checkNotSymlinkAndResolveParent(p, realBaseDir);
      return fs.readFile(safePath, "utf8");
    },
    write: async (p, s) => {
      const safePath = await checkNotSymlinkAndResolveParent(p, realBaseDir);
      const dir = path.dirname(safePath);
      const base = path.basename(safePath);
      const tmp = path.join(dir, `.${base}.${process.pid}.${crypto.randomUUID()}.tmp`);
      const handle = await fs.open(tmp, "w", 0o600);
      try {
        await handle.writeFile(s, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await fs.copyFile(safePath, `${safePath}.bak`);
      } catch (err) {
        if (!isErrnoCode(err, "ENOENT")) throw err;
      }
      await fs.rename(tmp, safePath);
    },
  });
}
