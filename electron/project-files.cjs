const { createHash, randomUUID } = require('node:crypto');
const { constants } = require('node:fs');
const { copyFile, cp, lstat, mkdir, readFile, realpath, rename, writeFile } = require('node:fs/promises');
const { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } = require('node:path');

function safeName(value, fallback) {
  const name = String(value || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 72).replace(/[. ]+$/, '');
  return /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name) ? `_${name}` : name || fallback;
}

function contained(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function localPath(path) {
  return typeof path === 'string' && isAbsolute(path) && !/^[\\/]{2}/.test(path) && !path.includes('\0');
}

async function info(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function freeName(parent, name, extension = '') {
  for (let index = 1; ; index++) {
    const path = join(parent, `${name}${index === 1 ? '' : ` (${index})`}${extension}`);
    if (!(await info(path))) return path;
  }
}

async function writeAtomic(path, content) {
  const temporary = join(dirname(path), `.orbit-${randomUUID()}.tmp`);
  await writeFile(temporary, content, { flag:'wx' });
  await rename(temporary, path);
}

function digest(content) { return createHash('sha256').update(content).digest('hex'); }

function orderedProjectFolders(folders) {
  const children = new Map();
  const ids = new Set();
  for (const folder of Array.isArray(folders) ? folders : []) {
    if (typeof folder?.id !== 'string' || !folder.id || ids.has(folder.id)) continue;
    ids.add(folder.id);
    const parent = folder.parentId || null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(folder);
  }
  const ordered = [...(children.get(null) || [])];
  for (const folder of ordered) ordered.push(...(children.get(folder.id) || []));
  return ordered;
}

class ProjectFiles {
  constructor(root, indexPath, previewPath = () => null) {
    this.root = resolve(root);
    this.indexPath = indexPath;
    this.previewPath = previewPath;
    this.directories = new Map();
    this.assets = new Map();
    this.exports = new Map();
    this.relocations = [];
  }

  async initialize() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      await mkdir(this.root, { recursive:true });
      await mkdir(dirname(this.indexPath), { recursive:true });
      let index;
      try { index = JSON.parse(await readFile(this.indexPath, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      this.directories = new Map(index?.directories || []);
      this.assets = new Map(index?.assets || []);
      this.exports = new Map(index?.exports || []);
    })().catch(error => { this.ready = null; throw error; });
    return this.ready;
  }

  storedDirectory(key) {
    const stored = this.directories.get(key);
    if (!stored || typeof stored.path !== 'string') return null;
    const base = localPath(stored.base) ? stored.base : this.root;
    const absolute = resolve(base, stored.path);
    return absolute !== base && contained(base, absolute) ? absolute : null;
  }

  async directory(key, parent, label, fallback, base = this.root) {
    const requested = safeName(label, fallback);
    const name = requested.toLowerCase() === 'workflow.json' ? `${requested} folder` : requested;
    const old = this.storedDirectory(key);
    const previous = old ? await info(old) : null;
    if (previous?.isDirectory() && dirname(old) === parent && this.directories.get(key).name === name) return old;
    const next = await freeName(parent, name);
    if (previous?.isDirectory()) {
      await rename(old, next);
      this.relocations.push([old, next]);
      for (const [id, record] of this.directories) {
        const path = this.storedDirectory(id);
        if (path && contained(old, path)) {
          record.base = base;
          record.path = relative(base, join(next, relative(old, path)));
        }
      }
    } else await mkdir(next);
    this.directories.set(key, { name, path:relative(base, next), base });
    return next;
  }

  async directoryFor(id) {
    await this.initialize();
    return this.storedDirectory(`graph:${id}`);
  }

  async fileFor(graphId, nodeId, slot) {
    const directory = await this.directoryFor(graphId);
    if (!directory) return null;
    try {
      const record = this.directories.get(`graph:${graphId}`);
      const base = localPath(record.base) ? record.base : this.root;
      const root = await realpath(directory);
      const expected = join(await realpath(base), relative(base, directory));
      if (relative(expected, root) !== '') return null;
      const index = JSON.parse(await readFile(join(root, 'workflow.json'), 'utf8'));
      const entry = index.nodes?.find(node => node.id === nodeId)?.assets?.find(asset => asset.slot === slot);
      if (typeof entry?.file !== 'string') return null;
      const target = resolve(root, entry.file);
      if (target === root || !contained(root, target)) return null;
      const path = await realpath(target);
      if (path === root || !contained(root, path)) return null;
      const details = await info(path);
      return details?.isFile() || details?.isDirectory() ? path : null;
    } catch { return null; }
  }

  async trashDirectories(keys, trashItem) {
    await this.initialize();
    const paths = new Set();
    let failed = 0;
    for (const key of new Set(keys)) {
      const folder = this.storedDirectory(key);
      if (!folder) continue;
      try {
        const details = await info(folder);
        if (!details) continue;
        const record = this.directories.get(key);
        const base = localPath(record.base) ? record.base : this.root;
        const expected = join(await realpath(base), relative(base, folder));
        if (!details.isDirectory() || relative(expected, await realpath(folder)) !== '') throw new Error('The folder location changed.');
        paths.add(folder);
      } catch { failed++; }
    }
    const roots = [...paths].filter(folder => ![...paths].some(parent => parent !== folder && contained(parent, folder)));
    for (const folder of roots) {
      try {
        await trashItem(folder);
        for (const key of this.directories.keys()) {
          const path = this.storedDirectory(key);
          if (path && contained(folder, path)) { this.directories.delete(key); this.exports.delete(key); }
        }
      } catch { failed++; }
    }
    await this.saveIndex();
    return { failed };
  }

  async saveIndex() {
    await writeAtomic(this.indexPath, JSON.stringify({
      directories:[...this.directories], assets:[...this.assets], exports:[...this.exports]
    }));
  }

  relocated(path) {
    return this.relocations.reduce((value, [old, next]) => contained(old, value) ? join(next, relative(old, value)) : value, path);
  }

  async contentAsset(directory, key, label, extension, content, mutable = false) {
    const hash = digest(content);
    const existing = this.assets.get(key);
    const cached = existing && join(directory, basename(existing.name));
    if (cached && existing.hash === hash && (await info(cached))?.isFile()) return cached;
    const path = mutable && cached ? cached : await freeName(directory, safeName(label, 'Node'), extension);
    if (mutable && cached) await writeAtomic(path, content);
    else await writeFile(path, content, { flag:'wx' });
    this.assets.set(key, { name:basename(path), hash });
    return path;
  }

  async pathAsset(directory, key, artifact) {
    if (!localPath(artifact.path)) throw new Error('Invalid local file path.');
    const origin = this.relocated(artifact.path);
    const source = await realpath(origin);
    if (!localPath(source)) throw new Error('The file is outside this computer.');
    const details = await info(source);
    const isFolder = artifact.kind === 'project';
    if (!details || (isFolder ? !details.isDirectory() : !details.isFile())) throw new Error('The file could not be located.');
    if (contained(directory, source)) return source;
    if (isFolder && contained(source, directory)) throw new Error('A folder cannot be copied into itself.');
    const stamp = `${source}\0${details.size}\0${details.mtimeMs}`;
    const existing = this.assets.get(key);
    const cached = existing && join(directory, basename(existing.name));
    if (cached && existing.stamp === stamp && await info(cached)) return cached;
    const extension = isFolder ? '' : extname(source).replace(/[^a-z0-9.]/gi, '').slice(0, 16);
    const label = safeName(isFolder ? basename(source) : basename(source, extname(source)), 'File');
    const name = `${label}${extension}`.toLowerCase() === 'workflow.json' ? `${label} asset` : label;
    const path = await freeName(directory, name, extension);
    if (isFolder) {
      const staging = join(directory, `.orbit-${randomUUID()}`);
      await cp(source, staging, { recursive:true, force:false, errorOnExist:true,
        filter: async entry => !(await lstat(entry)).isSymbolicLink() });
      await rename(staging, path);
    } else await copyFile(source, path, constants.COPYFILE_EXCL);
    this.assets.set(key, { name:basename(path), stamp });
    return path;
  }

  async archiveGraph(graph, parent, updates, issues, { base = this.root, name = graph.name, subspacesAt = null } = {}) {
    const unique = `graph:${graph.id}`;
    const directory = await this.directory(unique, parent, name, 'Project', base);
    const exportedNodes = [];
    for (const node of graph.nodes || []) {
      const key = slot => JSON.stringify([graph.id, node.id, slot]);
      const assets = [];
      const projectFile = async (slot, artifact, target, field) => {
        try {
          const label = artifact.name || node.title || (artifact.kind === 'list' ? 'List' : 'Text');
          let path;
          if (artifact.kind === 'image') {
            if (artifact.path) {
              try { path = await this.pathAsset(directory, key(slot), artifact); }
              catch { /* The preview is also available for legacy images and missing originals. */ }
            }
            const cachedPreview = this.previewPath(artifact.image);
            if (!path && cachedPreview) path = await this.pathAsset(directory, key(slot), { ...artifact, path:cachedPreview });
            if (!path) {
              const match = /^data:image\/(png|jpeg|webp|gif|bmp);base64,([a-z0-9+/=]+)$/i.exec(artifact.image || '');
              if (!match) throw new Error('Invalid image data.');
              const extension = match[1].toLowerCase();
              const stem = basename(artifact.name || 'Image', extname(artifact.name || ''));
              path = await this.contentAsset(directory, key(slot), stem, `.${extension === 'jpeg' ? 'jpg' : extension}`, Buffer.from(match[2], 'base64'));
            }
          } else if (artifact.kind === 'text' || artifact.kind === 'list') {
            const text = artifact.kind === 'list' ? (artifact.items || []).map(item =>
              typeof item === 'string' ? item : item?.text || item?.name || item?.kind || '').join('\n') : artifact.text || '';
            const editableSlot = !slot.startsWith('result:') && !slot.startsWith('list:');
            path = await this.contentAsset(directory, key(slot), label, '.txt', text, editableSlot);
          } else path = await this.pathAsset(directory, key(slot), artifact);
          assets.push({ slot, file:relative(directory, path) });
          if (target && target[field] !== path) {
            updates.push({ graphId:graph.id, nodeId:node.id, slot, from:target[field], to:path });
            target[field] = path;
          }
        } catch { issues.count++; }
      };
      if (node.type === 'prompt') await projectFile('text', { kind:'text', text:node.body });
      if (node.type === 'list') await projectFile('list', { kind:'list', items:node.results || node.items });
      if (node.type === 'agent' && node.instruction) await projectFile('instruction', { kind:'text', name:'Agent instruction', text:node.instruction });
      if (node.type === 'reference' && node.image) {
        await projectFile('reference', { kind:'image', image:node.image, name:node.imageName, path:node.imagePath }, node, 'imagePath');
      }
      if (node.artifact) {
        const slot = node.type === 'result' ? 'result:0' : 'artifact';
        const pathField = ['image','file','audio','video','project'].includes(node.artifact.kind) ? 'path' : null;
        await projectFile(slot, node.artifact, pathField ? node.artifact : null, pathField);
        if (node.artifact.kind === 'list') {
          for (const [index, value] of (node.artifact.items || []).entries()) {
            const item = typeof value === 'string' ? { kind:'text', text:value } : value;
            if (item && typeof item === 'object') await projectFile(`list:${index}`, item,
              ['image','file','audio','video','project'].includes(item.kind) ? item : null, 'path');
          }
        }
      }
      for (const [index, artifact] of (node.results || node.images || []).entries()) {
        await projectFile(`result:${index}`, artifact,
          ['image','file','audio','video','project'].includes(artifact.kind) ? artifact : null, 'path');
      }
      if (node.type === 'result' && !node.artifact && !node.images?.length && !node.results?.length) {
        if (node.image) await projectFile('legacy-image', { kind:'image', image:node.image });
        else if (node.status === 'complete' && typeof node.content === 'string') await projectFile('legacy-text', { kind:'text', text:node.content });
      }
      const child = node.type === 'subspace' && node.space
        ? await this.archiveGraph(node.space, subspacesAt || directory, updates, issues, { base }) : null;
      exportedNodes.push({ id:node.id, type:node.type, title:node.title, x:node.x, y:node.y, width:node.width, height:node.height,
        ...(node.groupId ? { groupId:node.groupId } : {}),
        ...(node.explicitOutput ? { explicitOutput:true } : {}),
        ...(node.outputMemberKind ? { outputMemberKind:node.outputMemberKind } : {}),
        ...(['comment', 'note'].includes(node.type) ? { body:node.body || '' } : {}),
        ...(node.type === 'comment' && Number.isFinite(node.pointerAngle) ? { pointerAngle:node.pointerAngle } : {}),
        ...(assets.length ? { assets } : {}), ...(child ? { subspace:relative(directory, child) } : {}) });
    }
    const snapshot = JSON.stringify({ id:graph.id, name, view:graph.view, nodes:exportedNodes, edges:graph.edges || [] }, null, 2) + '\n';
    const hash = digest(snapshot);
    const path = join(directory, 'workflow.json');
    if (this.exports.get(unique) !== hash || !(await info(path))?.isFile()) await writeAtomic(path, snapshot);
    this.exports.set(unique, hash);
    return directory;
  }

  async sync(state) {
    await this.initialize();
    const updates = [], issues = { count:0 };
    let failed = false;
    const folders = new Map();
    for (const folder of state.projectFolders || []) {
      folders.set(folder.id, await this.directory(`folder:${folder.id}`, this.root, folder.name, 'Folder'));
    }
    for (const project of state.projects || []) {
      if (!project.mainName) {
        await this.archiveGraph(project, folders.get(project.folderId) || this.root, updates, issues);
        continue;
      }
      try {
        const base = project.projectParent ? await realpath(project.projectParent) : this.root;
        if (!localPath(base) || !(await info(base))?.isDirectory()) throw new Error('Invalid project location.');
        const root = await this.directory(`project-root:${project.id}`, base, project.name, 'Project', base);
        await this.archiveGraph(project, root, updates, issues, { base, name:project.mainName, subspacesAt:root });
        const local = new Map([[null, root]]);
        for (const folder of orderedProjectFolders(project.localFolders)) {
          const parent = local.get(folder.parentId || null);
          if (!parent) continue;
          local.set(folder.id, await this.directory(`project-folder:${project.id}:${folder.id}`, parent, folder.name, 'Folder', base));
        }
      } catch (error) {
        console.error('Apsis project folder could not be updated', error?.code || error?.name);
        failed = true;
      }
    }
    await this.saveIndex();
    return { updates, missing:issues.count, failed };
  }
}

module.exports = { ProjectFiles, contained, localPath, orderedProjectFolders, safeName };
