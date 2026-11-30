const { createHash, randomUUID } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { mkdir, rename, rm, stat } = require('node:fs/promises');
const { join } = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const REPOSITORY = 'GeorgyRomanov/Orbit';
const RELEASES = 'https://github.com/' + REPOSITORY + '/releases';
const LATEST = 'https://api.github.com/repos/' + REPOSITORY + '/releases/latest';
const MAX_BYTES = 512 * 1024 * 1024;
const downloadHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const headers = { 'User-Agent': 'appsis-desktop' };

function versionParts(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(value)) return null;
  return value.split('.').map(Number);
}

function isNewer(candidate, current) {
  const next = versionParts(candidate);
  const previous = versionParts(current);
  if (!next || !previous) return false;
  const firstDifference = next.findIndex((part, index) => part !== previous[index]);
  return firstDifference !== -1 && next[firstDifference] > previous[firstDifference];
}

async function findUpdate(current, fetcher = fetch) {
  const response = await fetcher(LATEST, { headers, redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub Releases is unavailable.');
  const release = await response.json();
  const version = /^v(.+)$/.exec(release.tag_name)?.[1];
  if (release.draft || release.prerelease || !isNewer(version, current)) return null;
  const name = `appsis-Setup-${version}-Windows-x64.exe`;
  const url = `${RELEASES}/download/v${version}/${name}`;
  const asset = Array.isArray(release.assets) && release.assets.find(item => item.name === name && item.state === 'uploaded');
  if (!asset || asset.browser_download_url !== url || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_BYTES) return null;
  return { version, name, url, bytes: asset.size, sha256: asset.digest.slice(7).toLowerCase() };
}

async function verifyInstaller(path, update) {
  const file = await stat(path).catch(() => null);
  if (!file?.isFile() || file.size !== update.bytes) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex') === update.sha256;
}

async function openDownload(start, fetcher) {
  let url = new URL(start);
  const signal = AbortSignal.timeout(10 * 60 * 1000);
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== 'https:' || !downloadHosts.has(url.hostname) || url.port || url.username || url.password)
      throw new Error('Unexpected release asset location.');
    const response = await fetcher(url.href, { headers, redirect: 'manual', signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) break;
      url = new URL(location, url);
      continue;
    }
    if (response.ok && response.body) return response.body;
    throw new Error('Could not download the update.');
  }
  throw new Error('Could not resolve the release asset.');
}

async function downloadUpdate(directory, update, fetcher = fetch) {
  await mkdir(directory, { recursive: true });
  const destination = join(directory, update.name);
  if (await verifyInstaller(destination, update)) return destination;
  const temporary = join(directory, `.${randomUUID()}.download`);
  let received = 0;
  const hash = createHash('sha256');
  const check = new Transform({
    transform(chunk, _encoding, done) {
      received += chunk.length;
      if (received > update.bytes) return done(new Error('The update exceeds its published size.'));
      hash.update(chunk);
      done(null, chunk);
    }
  });
  try {
    const body = await openDownload(update.url, fetcher);
    await pipeline(Readable.fromWeb(body), check, createWriteStream(temporary, { flags: 'wx' }));
    if (received !== update.bytes || hash.digest('hex') !== update.sha256)
      throw new Error('The installer does not match the GitHub release.');
    await rename(temporary, destination);
    return destination;
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

module.exports = { findUpdate, downloadUpdate, verifyInstaller };
