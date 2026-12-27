import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongod: MongoMemoryServer | undefined;
let stores: typeof import('../src/storage/index.js');
beforeAll(async () => {
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p20_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  stores = await import('../src/storage/index.js');
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });

const read = async (s: NodeJS.ReadableStream) => { const out: Buffer[] = []; for await (const c of s) out.push(Buffer.from(c as Buffer)); return Buffer.concat(out); };

describe('GridFS object store', () => {
  it('round-trips bytes, including data larger than one GridFS chunk', async () => {
    const small = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const big = Buffer.alloc(600 * 1024, 7);             // > 2 chunks of 255 KB
    for (const data of [small, big]) {
      const key = await stores.gridfsStore.put(data, 'jpg');
      expect(key).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{32}\.jpg$/);
      expect((await read(stores.gridfsStore.stream(key))).equals(data)).toBe(true);
    }
  });
  it('removes a file, and reading it afterwards errors instead of returning data', async () => {
    const key = await stores.gridfsStore.put(Buffer.from('abc'), 'png');
    await stores.gridfsStore.remove(key);
    await expect(read(stores.gridfsStore.stream(key))).rejects.toBeTruthy();
    await expect(stores.gridfsStore.remove(key)).resolves.toBeUndefined();   // removing twice is harmless
  });
  it('refuses keys that are not server-generated', async () => {
    expect(() => stores.gridfsStore.stream('../../etc/passwd')).toThrow('invalid storage key');
    await expect(stores.gridfsStore.remove('ab/not-a-key.jpg')).rejects.toThrow('invalid storage key');
  });
  it('defaults to the filesystem store', () => { expect(stores.storage).toBe(stores.fsStore); });
});
