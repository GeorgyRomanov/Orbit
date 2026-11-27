const { randomUUID } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { stat } = require('node:fs/promises');
const { extname, isAbsolute } = require('node:path');
const { Readable } = require('node:stream');

const formats = {
  audio: {
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac',
    flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', weba: 'audio/webm'
  },
  video: { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg' }
};
const sourceByPath = new Map();
const sources = new Map();

function mediaType(path) {
  if (typeof path !== 'string') return null;
  const extension = extname(path).slice(1).toLowerCase();
  for (const [kind, extensions] of Object.entries(formats)) {
    if (Object.hasOwn(extensions, extension)) return { kind, mime: extensions[extension] };
  }
  return null;
}

function mediaExtensions(kind) {
  return Object.keys(formats[kind] || {});
}

function registerMedia(artifact) {
  const path = artifact?.path;
  if (!path || mediaType(path)?.kind !== artifact.kind || !isAbsolute(path) || /^[\\/]{2}/.test(path) || path.includes('\0')) return;
  if (sourceByPath.has(path)) return;
  const id = randomUUID();
  sourceByPath.set(path, id);
  sources.set(id, path);
}

async function mediaSource(path) {
  const id = sourceByPath.get(path);
  if (!id) throw new Error('This media file is unavailable.');
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new Error('The media file was not found.');
  return { url: `orbit-media://asset/${id}`, size: info.size };
}

function parseRange(range, size) {
  if (!range) return [0, size - 1];
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start < size && end >= start ? [start, end] : null;
}

async function serveMedia(request) {
  const url = new URL(request.url);
  const path = url.hostname === 'asset' && sources.get(url.pathname.slice(1));
  const info = path && await stat(path).catch(() => null);
  if (!info?.isFile()) return new Response(null, { status: 404 });
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
  const range = request.headers.get('range');
  const bounds = parseRange(range, info.size);
  const headers = {
    'Accept-Ranges': 'bytes', 'Content-Type': mediaType(path).mime,
    'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store'
  };
  if (!bounds) {
    headers['Content-Range'] = `bytes */${info.size}`;
    return new Response(null, { status: 416, headers });
  }
  const [start, end] = bounds;
  headers['Content-Length'] = String(end - start + 1);
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
  const body = request.method === 'HEAD' || !info.size ? null : Readable.toWeb(createReadStream(path, { start, end }));
  return new Response(body, { status: range ? 206 : 200, headers });
}

module.exports = { mediaType, mediaExtensions, registerMedia, mediaSource, serveMedia };
