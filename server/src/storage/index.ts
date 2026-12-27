import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { env } from '../config/env.js';

/** Object-storage seam. Local filesystem (default) or MongoDB GridFS (STORAGE_DRIVER=gridfs); an S3/MinIO implementation can replace it without touching callers.
 *  Keys are server-generated (never derived from user input) and files are only reachable through authenticated API routes. */
export interface ObjectStore {
  put(data: Buffer, ext: string): Promise<string>;
  stream(key: string): NodeJS.ReadableStream;
  remove(key: string): Promise<void>;
}
const root = () => path.resolve(env.UPLOAD_DIR);
const KEY_RE = /^[0-9a-f]{2}\/[0-9a-f]{32}\.(jpg|png|webp|mp4|webm)$/;
const resolveKey = (key: string) => { if (!KEY_RE.test(key)) throw new Error('invalid storage key'); return path.join(root(), key); };

const newKey = (ext: string) => { const id = crypto.randomBytes(16).toString('hex'); return `${id.slice(0, 2)}/${id}.${ext}`; };
const assertKey = (key: string) => { if (!KEY_RE.test(key)) throw new Error('invalid storage key'); return key; };

export const fsStore: ObjectStore = {
  async put(data, ext) {
    const key = newKey(ext);
    const full = resolveKey(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data, { mode: 0o640 });
    return key;
  },
  stream: (key) => createReadStream(resolveKey(key)),
  async remove(key) { await fs.rm(resolveKey(key), { force: true }); },
};

/** GridFS keeps files in the same MongoDB as the rest of the data, so they survive restarts on hosts without a persistent disk.
 *  It shares the database quota (Atlas M0 is 512 MB), so lower MAX_IMAGE_MB / MAX_VIDEO_MB when using it. */
const bucket = () => {
  const db = mongoose.connection.db;
  if (!db) throw new Error('database is not connected');
  return new mongoose.mongo.GridFSBucket(db, { bucketName: 'uploads' });
};
export const gridfsStore: ObjectStore = {
  async put(data, ext) {
    const key = newKey(ext);
    await new Promise<void>((resolve, reject) => {
      const up = bucket().openUploadStream(key);
      up.once('finish', () => resolve());
      up.once('error', reject);
      up.end(data);
    });
    return key;
  },
  stream: (key) => bucket().openDownloadStreamByName(assertKey(key)),
  async remove(key) {
    const b = bucket();
    for await (const f of b.find({ filename: assertKey(key) })) await b.delete(f._id);
  },
};

export const storage: ObjectStore = env.STORAGE_DRIVER === 'gridfs' ? gridfsStore : fsStore;
