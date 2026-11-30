const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const { mkdtemp, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { findUpdate, downloadUpdate, verifyInstaller } = require('./updates.cjs');

const payload = Buffer.from('example installer bytes');
const asset = {
  name: 'appsis-Setup-1.10.0-Windows-x64.exe', state: 'uploaded', size: payload.length,
  browser_download_url: 'https://github.com/GeorgyRomanov/Orbit/releases/download/v1.10.0/appsis-Setup-1.10.0-Windows-x64.exe',
  digest: 'sha256:' + createHash('sha256').update(payload).digest('hex')
};
const metadata = (assetChanges = {}, releaseChanges = {}) => async () => Response.json({
  tag_name: 'v1.10.0', assets: [{ ...asset, ...assetChanges }], ...releaseChanges
});

test('selects only a newer stable installer from the fixed release repository', async () => {
  assert.equal((await findUpdate('1.9.9', metadata())).version, '1.10.0');
  assert.equal(await findUpdate('1.10.0', metadata()), null);
  assert.equal(await findUpdate('2.0.0', metadata()), null);
  assert.equal(await findUpdate('1.9.9', metadata({}, { prerelease: true })), null);
  assert.equal(await findUpdate('1.9.9', metadata({ digest: null })), null);
  assert.equal(await findUpdate('1.9.9', metadata({ browser_download_url: 'https://example.com/installer.exe' })), null);
});

test('verifies and restages the cached installer, even after corruption', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'appsis-updates-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const update = await findUpdate('1.9.9', metadata());
  const download = async url => url === update.url
    ? new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/installer' } })
    : new Response(payload);
  const path = await downloadUpdate(directory, update, download);
  assert.equal(await verifyInstaller(path, update), true);
  await writeFile(path, Buffer.alloc(payload.length));
  assert.equal(await verifyInstaller(path, update), false);
  assert.equal(await downloadUpdate(directory, update, download), path);
  assert.equal(await verifyInstaller(path, update), true);
});

test('discards incomplete or tampered downloads and rejects foreign redirects', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'appsis-updates-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const update = await findUpdate('1.9.9', metadata());
  await assert.rejects(() => downloadUpdate(directory, update, async () => new Response('partial')), /does not match/);
  await assert.rejects(() => downloadUpdate(directory, update, async () => new Response(Buffer.alloc(payload.length))), /does not match/);
  await assert.rejects(() => downloadUpdate(directory, update, async () =>
    new Response(null, { status: 302, headers: { location: 'https://example.com/file.exe' } })), /Unexpected release/);
  assert.deepEqual(await readdir(directory), []);
});
