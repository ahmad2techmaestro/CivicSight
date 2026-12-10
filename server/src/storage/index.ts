import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { env } from '../config/env.js';

/** Object-storage seam. Local filesystem implementation now; an S3/MinIO implementation can replace it without touching callers.
 *  Keys are server-generated (never derived from user input) and files are only reachable through authenticated API routes. */
export interface ObjectStore {
  put(data: Buffer, ext: string): Promise<string>;
  stream(key: string): NodeJS.ReadableStream;
  remove(key: string): Promise<void>;
}
const root = () => path.resolve(env.UPLOAD_DIR);
const KEY_RE = /^[0-9a-f]{2}\/[0-9a-f]{32}\.(jpg|png|webp|mp4|webm)$/;
const resolveKey = (key: string) => { if (!KEY_RE.test(key)) throw new Error('invalid storage key'); return path.join(root(), key); };

export const storage: ObjectStore = {
  async put(data, ext) {
    const id = crypto.randomBytes(16).toString('hex');
    const key = `${id.slice(0, 2)}/${id}.${ext}`;
    const full = resolveKey(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data, { mode: 0o640 });
    return key;
  },
  stream: (key) => createReadStream(resolveKey(key)),
  async remove(key) { await fs.rm(resolveKey(key), { force: true }); },
};
