const { randomUUID } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const { lstat, readFile, readdir, realpath, rename, rm, writeFile } = require('node:fs/promises');
const { basename, dirname, extname, join, resolve } = require('node:path');
const { pipeline } = require('node:stream/promises');
const { ZipFile } = require('yazl');
const { contained, localPath, orderedProjectFolders, safeName } = require('./project-files.cjs');

const format = 'appsis-project';
const configName = 'project.appsis';
const maxConfigBytes = 50_000_000;
const maxImageBytes = 64 * 1024 * 1024;
const types = new Set(['agent','prompt','reference','list','result','group','note','comment','audio','video','file','project','subspace','input','output']);
const assetKinds = new Set(['image','audio','video','file','project']);
const imageTypes = { png:'png', jpg:'jpeg', jpeg:'jpeg', webp:'webp', gif:'gif', bmp:'bmp' };
const providerFields = {
  codexSettings:['model','effort','approveForMe','approvalMode'],
  openCodeSettings:['model','agent','variant'],
  copilotSettings:['model','mode','effort','permissions'],
  serverSettings:['model','effort','agent','session'],
  streamSettings:['model','mode','effort','agent','sandbox'],
  claudeSettings:['model','effort','permissions']
};

function fields(value, keys) {
  return Object.fromEntries(keys.flatMap(key => {
    const item = value?.[key];
    return typeof item === 'string' || typeof item === 'boolean' || Number.isFinite(item) ? [[key,item]] : [];
  }));
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function object(value) {
  return value && !Array.isArray(value) && typeof value === 'object';
}

async function mapArtifact(value, asset, depth = 0) {
  if (!object(value)) return null;
  if (value.kind === 'text') return { kind:'text', text:text(value.text), ...(value.editable ? { editable:true } : {}) };
  if (value.kind === 'list' && depth === 0 && Array.isArray(value.items)) {
    const items = [];
    for (const item of value.items) {
      const mapped = typeof item === 'string' ? item : await mapArtifact(item, asset, depth + 1);
      if (mapped !== null) items.push(mapped);
    }
    return { kind:'list', items };
  }
  return assetKinds.has(value.kind) ? asset(value) : null;
}

async function projectGraph(graph, context, depth = 0) {
  if (!object(graph) || typeof graph.id !== 'string' || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)
    || depth > 24 || graph.nodes.length > 5000 || graph.edges.length > 20000) throw new Error('The project canvas is invalid.');
  const { full, importing, asset } = context;
  const nodes = graph.nodes.filter(node => !node?.internalOutput);
  const ids = new Map();
  for (const node of nodes) {
    if (!object(node) || typeof node.id !== 'string' || ids.has(node.id) || !types.has(node.type)) {
      throw new Error('The project contains an invalid node.');
    }
    ids.set(node.id, importing ? randomUUID() : node.id);
  }
  const result = {
    id:importing ? randomUUID() : graph.id, name:text(graph.name, 'Project').slice(0, 72) || 'Project',
    view:fields(graph.view, ['x','y','zoom']), nodes:[], edges:[], messages:[]
  };
  result.view = {
    x:Number.isFinite(result.view.x) ? result.view.x : 0, y:Number.isFinite(result.view.y) ? result.view.y : 0,
    zoom:Number.isFinite(result.view.zoom) ? Math.max(.05, Math.min(8, result.view.zoom)) : 1
  };
  if (depth === 0) {
    result.mainName = text(graph.mainName, 'Main').slice(0, 72) || 'Main';
    result.folder = '';
    result.folderId = null;
    result.color = /^#[0-9a-f]{6}$/i.test(graph.color) ? graph.color : '#a28cdb';
    const folders = new Map();
    result.localFolders = [];
    for (const folder of orderedProjectFolders(graph.localFolders)) {
      const id = importing ? randomUUID() : folder.id;
      folders.set(folder.id, id);
      result.localFolders.push({ id, name:text(folder.name,'Folder').slice(0,80), parentId:folders.get(folder.parentId) || null,
        collapsed:Boolean(folder.collapsed) });
    }
  }
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  for (const source of nodes) {
    const node = { id:ids.get(source.id), type:source.type, x:Number.isFinite(source.x) ? source.x : 0, y:Number.isFinite(source.y) ? source.y : 0 };
    Object.assign(node, fields(source, ['width','height','iterations','imageInputMode','runMode','pointerAngle',
      'outputArtifactKind','outputMemberKind','resultGridWidth','imageGridWidth','explicitOutput','outputMembersReady']));
    if (source.groupId) {
      const ancestors = new Set([source.id]);
      let parent = nodeById.get(source.groupId);
      while (parent && !ancestors.has(parent.id)) {
        ancestors.add(parent.id);
        parent = nodeById.get(parent.groupId);
      }
      const group = nodeById.get(source.groupId);
      if (!parent && (group?.type === 'group' || group?.explicitOutput)) node.groupId = ids.get(group.id);
      else delete node.outputMemberKind;
    } else delete node.outputMemberKind;
    if (full) Object.assign(node, fields(source, ['title','customTitle','body','instruction','content']));
    else {
      node.title = '';
      if (['prompt','comment','note'].includes(node.type)) node.body = '';
      if (node.type === 'agent') node.instruction = '';
    }
    if (node.type === 'agent') {
      node.agentId = text(source.agentId);
      context.agentIds.add(node.agentId);
      for (const [key, keys] of Object.entries(providerFields)) {
        if (object(source[key])) node[key] = fields(source[key], keys);
      }
      if (object(source.codexSettings?.customPermissions)) {
        node.codexSettings.customPermissions = fields(source.codexSettings.customPermissions, ['sandbox','policy','reviewer']);
      }
    }
    if (node.type === 'subspace') {
      node.space = await projectGraph(source.space, context, depth + 1);
      node.space.id = node.id;
    }
    const cachedGroup = node.explicitOutput && node.outputMembersReady;
    if (full && !cachedGroup) {
      if (node.type === 'reference' && (source.image || source.imagePath)) {
        const mapped = await mapArtifact({ kind:'image', image:source.image, path:source.imagePath, name:source.imageName }, asset);
        node.image = mapped.image || '';
        node.imagePath = mapped.path;
        node.imageName = mapped.name;
      }
      const value = await mapArtifact(source.artifact, asset);
      if (value) node.artifact = value;
      const originals = source.results || source.images;
      if (Array.isArray(originals)) {
        node.results = [];
        for (const item of originals) {
          const mapped = await mapArtifact(item, asset);
          if (mapped) node.results.push(mapped);
        }
      }
    }
    if (node.type === 'list') {
      node.results ||= [];
      if (!full && !node.outputArtifactKind) {
        const kind = source.outputMemberKind || source.results?.[0]?.kind || (source.items?.length ? 'text' : '');
        if (kind === 'text' || assetKinds.has(kind)) node.outputArtifactKind = kind;
      }
    }
    if (node.type === 'result') node.status = full && (node.artifact || node.results?.length || node.content || cachedGroup) ? 'complete' : 'idle';
    if (full && Array.isArray(source.outputResultIds)) {
      const visible = source.outputResultIds.map(id => ids.get(id)).filter(Boolean);
      if (visible.length) node.outputResultIds = visible;
    }
    result.nodes.push(node);
  }
  for (const edge of graph.edges) {
    if (!ids.has(edge?.from) || !ids.has(edge?.to) || !['data','input','output','prompt','reference'].includes(edge.toPort)) continue;
    if (edge.fromItem != null && (!Number.isInteger(edge.fromItem) || edge.fromItem < 0)) continue;
    result.edges.push({
      id:importing ? randomUUID() : text(edge.id, randomUUID()), from:ids.get(edge.from), to:ids.get(edge.to), toPort:edge.toPort,
      ...(edge.fromItem == null ? {} : { fromItem:edge.fromItem }),
      ...(edge.fromGroup === 'text' || assetKinds.has(edge.fromGroup) ? { fromGroup:edge.fromGroup } : {})
    });
  }
  return result;
}

function selectedAgents(agents, ids) {
  return (Array.isArray(agents) ? agents : []).filter(agent => ids.has(agent?.id) && typeof agent.provider === 'string')
    .map(agent => ({ id:agent.id, name:text(agent.name, agent.provider).slice(0,60), provider:agent.provider.slice(0,60) }));
}

function privateDirectoryEntry(name) {
  const lower = name.toLowerCase();
  return ['.git','.ssh','.aws','.npmrc','.netrc','.pypirc','id_rsa','id_ed25519'].includes(lower)
    || /^\.env(?:\.|$)/.test(lower) && !/\.(?:example|sample|template)$/.test(lower);
}

async function collectDirectory(source, destination, entries, excludedPath, skipped) {
  entries.push({ directory:true, destination });
  for (const entry of await readdir(source, { withFileTypes:true })) {
    const path = join(source, entry.name);
    if (path.toLowerCase() === excludedPath) continue;
    const target = `${destination}/${entry.name}`;
    if (privateDirectoryEntry(entry.name)) { skipped.push(target); continue; }
    if (entry.isDirectory()) await collectDirectory(path, target, entries, excludedPath, skipped);
    else if (entry.isFile()) entries.push({ path, destination:target });
  }
}

function exportAssets(entries, excludedPath, skipped) {
  const files = new Map();
  return async value => {
    const kind = value.kind;
    const label = text(value.name, kind).slice(0,180);
    let path;
    if (localPath(value.path)) {
      const local = await lstat(value.path).catch(() => null);
      if (kind === 'project' ? local?.isDirectory() : local?.isFile()) path = value.path;
    }
    const match = kind === 'image' && /^data:image\/(png|jpeg|webp|gif|bmp);base64,([a-z0-9+/=]+)$/i.exec(value.image || '');
    if (kind === 'image' && path) {
      const info = await lstat(path);
      if (!imageTypes[extname(path).slice(1).toLowerCase()] || info.size > maxImageBytes) {
        throw new Error(`Could not include the original image “${label}”. Add it as a File to share it in full.`);
      }
    }
    if (!path && !match) throw new Error(`Could not include “${label}”. Make sure it is available on this computer.`);
    const key = path || value.image;
    if (!files.has(key)) {
      const extension = kind === 'project' ? '' : path ? extname(path) : `.${match[1].toLowerCase().replace('jpeg','jpg')}`;
      const name = safeName(basename(label, extname(label)), kind);
      const destination = `assets/${randomUUID().slice(0,8)}-${name}${extension}`;
      if (kind === 'project') await collectDirectory(path, destination, entries, excludedPath, skipped);
      else if (path) entries.push({ path, destination });
      else entries.push({ data:Buffer.from(match[2], 'base64'), destination });
      files.set(key, destination);
    }
    return { kind, name:label, path:files.get(key) };
  };
}

function importAssets(folder) {
  return async value => {
    const parts = text(value.path).split('/');
    if (parts.length < 2 || parts[0] !== 'assets'
      || parts.some(part => !part || /^\.{1,2}$/.test(part) || /[<>:"\\|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part))) {
      throw new Error('The config contains an invalid asset path.');
    }
    const candidate = join(folder, ...parts);
    const target = await realpath(candidate).catch(() => null);
    if (!target) throw new Error('An asset is missing. Extract the ZIP in full and keep its assets folder beside the config.');
    const assetRoot = join(folder, 'assets');
    if (target === assetRoot || !contained(assetRoot, target)) throw new Error('An asset points outside the extracted project.');
    const info = await lstat(target);
    if (value.kind === 'project' ? !info.isDirectory() : !info.isFile()) throw new Error('An asset has the wrong file type.');
    const artifact = { kind:value.kind, name:text(value.name, basename(target)).slice(0,180), path:target };
    if (artifact.kind === 'image') {
      const mime = imageTypes[extname(target).slice(1).toLowerCase()];
      if (!mime || info.size > maxImageBytes) throw new Error('The project contains an unsupported image.');
      artifact.image = `data:image/${mime};base64,${(await readFile(target)).toString('base64')}`;
    }
    return artifact;
  };
}

async function prepareProjectShare(source, agents, mode, excludedPath) {
  if (!['full','workspace'].includes(mode)) throw new Error('Choose a project share type.');
  const full = mode === 'full';
  const entries = [];
  const skipped = [];
  const agentIds = new Set();
  const project = await projectGraph(source, { full, asset:exportAssets(entries, excludedPath, skipped), agentIds });
  const manifest = Buffer.from(JSON.stringify({ format, version:1, mode, project, agents:selectedAgents(agents, agentIds) }, null, 2));
  if (manifest.length > maxConfigBytes) throw new Error('The project config is too large to share.');
  return { entries, skipped, manifest };
}

async function previewProjectShare(source, agents) {
  const { entries, skipped } = await prepareProjectShare(source, agents, 'full');
  const label = path => path.replace(/^assets\/[a-f0-9]{8}-/, '');
  return { count:entries.filter(entry => !entry.directory).length,
    files:entries.filter(entry => !entry.directory).map(entry => label(entry.destination)), skipped:skipped.map(label) };
}

async function writeProjectShare(destination, source, agents, mode) {
  const { entries, manifest } = await prepareProjectShare(source, agents, mode, resolve(destination).toLowerCase());
  const full = mode === 'full';
  const temporary = join(dirname(destination), `.appsis-${randomUUID()}.tmp`);
  try {
    if (full) {
      const zip = new ZipFile();
      zip.on('error', error => zip.outputStream.destroy(error));
      zip.addBuffer(manifest, configName);
      for (const entry of entries) {
        if (entry.directory) zip.addEmptyDirectory(entry.destination);
        else if (entry.path) zip.addFile(entry.path, entry.destination);
        else zip.addBuffer(entry.data, entry.destination);
      }
      zip.end();
      await pipeline(zip.outputStream, createWriteStream(temporary, { flags:'wx' }));
    } else await writeFile(temporary, manifest, { flag:'wx' });
    await rename(temporary, destination);
  } finally { await rm(temporary, { force:true }).catch(() => {}); }
}

async function readProjectShare(path) {
  if (!localPath(path) || extname(path).toLowerCase() !== '.appsis') throw new Error('Select an .appsis project config.');
  const info = await lstat(path);
  if (!info.isFile() || info.size > maxConfigBytes) throw new Error('The project config is invalid or too large.');
  let manifest;
  try { manifest = JSON.parse(await readFile(path, 'utf8')); }
  catch { throw new Error('The .appsis project config could not be read.'); }
  if (manifest?.format !== format || manifest.version !== 1 || !['full','workspace'].includes(manifest.mode)) {
    throw new Error('This project config format is unsupported.');
  }
  const folder = await realpath(dirname(path));
  const full = manifest.mode === 'full';
  const agentIds = new Set();
  const project = await projectGraph(manifest.project, { importing:true, full, asset:importAssets(folder), agentIds });
  project.projectParent = folder;
  if (full) project.folder = folder;
  return { project, agents:selectedAgents(manifest.agents, agentIds) };
}

module.exports = { previewProjectShare, readProjectShare, writeProjectShare };
