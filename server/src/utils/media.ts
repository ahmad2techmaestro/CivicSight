// Content-type detection from magic bytes. Client-declared MIME types and file extensions are never trusted.
export type Sniffed = { kind: 'image' | 'video'; mime: string; ext: string } | null;
export function sniff(b: Buffer): Sniffed {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'image', mime: 'image/png', ext: 'png' };
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { kind: 'image', mime: 'image/webp', ext: 'webp' };
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') return { kind: 'video', mime: 'video/mp4', ext: 'mp4' };
  if (b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return { kind: 'video', mime: 'video/webm', ext: 'webm' };
  return null;
}
export const safeName = (n: string | undefined) => (n ?? 'upload').replace(/[^\w.\- ]/g, '_').slice(0, 120);
