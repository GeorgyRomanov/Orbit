const { createHash, randomUUID } = require('node:crypto');
const { mkdir, readFile, rename, stat, unlink, writeFile } = require('node:fs/promises');
const { join } = require('node:path');

const prefix = 'appsis-preview:';
const refPattern = /^appsis-preview:([a-f0-9]{64}\.(png|jpeg|webp|gif|bmp))$/;
const dataPattern = /^data:image\/(png|jpeg|webp|gif|bmp);base64,([a-z0-9+/=]+)$/i;
const maximumDataLength = 90_000_000;

function previewPath(root, ref) {
  const file = typeof ref === 'string' ? refPattern.exec(ref)?.[1] : null;
  return file ? join(root, file) : null;
}

async function storePreview(root, data) {
  const match = typeof data === 'string' && data.length <= maximumDataLength ? dataPattern.exec(data) : null;
  if (!match) throw new Error('Could not read the image preview.');
  const bytes = Buffer.from(match[2], 'base64');
  const name = createHash('sha256').update(bytes).digest('hex') + '.' + match[1].toLowerCase();
  const ref = prefix + name;
  const path = previewPath(root, ref);
  if ((await stat(path).catch(() => null))?.isFile()) return ref;
  await mkdir(root, { recursive:true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, bytes, { flag:'wx' });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(() => {}); }
  return ref;
}

async function restorePreviews(value, root) {
  const sources = new Map();
  const pending = [value];
  while (pending.length) {
    const entry = pending.pop();
    if (!entry || typeof entry !== 'object') continue;
    for (const [key, child] of Object.entries(entry)) {
      if (key === 'image' && typeof child === 'string') {
        const path = previewPath(root, child);
        if (!path) continue;
        if (!sources.has(child)) {
          const mime = refPattern.exec(child)[2];
          const bytes = await readFile(path).catch(() => null);
          sources.set(child, bytes ? `data:image/${mime};base64,${bytes.toString('base64')}` : child);
        }
        entry[key] = sources.get(child);
      } else if (child && typeof child === 'object') pending.push(child);
    }
  }
  return sources.size > 0;
}

module.exports = { previewPath, restorePreviews, storePreview };
