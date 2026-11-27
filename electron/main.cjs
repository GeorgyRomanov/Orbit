const { app, BrowserWindow, dialog, ipcMain, protocol, shell } = require('electron');
const { basename, extname, isAbsolute, join, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { copyFile, readFile, writeFile, rename, mkdir, stat } = require('node:fs/promises');
const { CodexError, codexAvailable, codexConnectionStatus, codexModels, runCodex, signInCodex, stopCodex } = require('./codex.cjs');
const { mediaType, mediaExtensions, registerMedia, mediaSource, serveMedia } = require('./media.cjs');
const { ProjectFiles } = require('./project-files.cjs');
const { readClipboardFilePaths } = require('./clipboard-files.cjs');
app.commandLine.appendSwitch('lang', 'en-US');
protocol.registerSchemesAsPrivileged([{
  scheme: 'orbit-media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
}]);

let win;
let saveQueue = Promise.resolve();
const codexRequests = new Map();
let codexLogin;
const codexExecutableFile = () => join(app.getPath('userData'), 'codex-executable.txt');
const preferredCodex = () => readFile(codexExecutableFile(), 'utf8').then(text => text.trim(), () => '');
const appFrame = event => event.sender === win?.webContents && event.senderFrame === win.webContents.mainFrame;
const statePath = () => join(app.getPath('userData'), 'workspace.json');
let projectFiles;
const files = () => projectFiles ||= new ProjectFiles(join(app.getPath('documents'), 'Orbit Projects'),
  join(app.getPath('userData'), 'project-files-index.json'));

function registerArtifactMedia(artifact) {
  if (artifact?.kind === 'list') {
    for (const item of artifact.items || []) registerMedia(item);
  } else registerMedia(artifact);
}

function registerWorkspaceMedia(projects) {
  const graphs = Array.isArray(projects) ? [...projects] : [];
  for (const graph of graphs) {
    if (!Array.isArray(graph?.nodes)) continue;
    for (const node of graph.nodes) {
      registerArtifactMedia(node?.artifact);
      for (const result of node?.results || []) registerMedia(result);
      if (node?.type === 'subspace' && node.space) graphs.push(node.space);
    }
  }
}

function saveWorkspace(state) {
  const save = saveQueue.then(async () => {
    let archive = { updates: [], missing: 0 };
    try { archive = await files().sync(state); }
    catch (error) {
      archive.failed = true;
      console.error('Orbit project files error', error?.code || error?.name);
    }
    registerWorkspaceMedia(state.projects);
    await mkdir(app.getPath('userData'), { recursive: true });
    const raw = JSON.stringify(state);
    const temporary = statePath() + '.tmp';
    await writeFile(temporary, raw, 'utf8');
    await rename(temporary, statePath());
    return { ...archive, raw };
  });
  saveQueue = save.catch(() => {});
  return save;
}

ipcMain.handle('codex:available', async event => appFrame(event) && codexAvailable(app.getPath('temp'), await preferredCodex()));
ipcMain.handle('codex:connection-status', async event => appFrame(event)
  ? codexConnectionStatus(app.getPath('temp'), await preferredCodex()) : 'unavailable');
ipcMain.handle('codex:locate', async event => {
  if (!appFrame(event)) return null;
  const { canceled, filePaths:[file] } = await dialog.showOpenDialog(win, {
    title:'Locate Codex', properties:['openFile'], filters:[{ name:'Codex executable', extensions:['exe'] }]
  });
  if (canceled || !file) return null;
  if (basename(file).toLowerCase() !== 'codex.exe' || /^[\\/]{2}/.test(file)) return 'invalid';
  await mkdir(app.getPath('userData'), { recursive:true });
  await writeFile(codexExecutableFile(), file, 'utf8');
  return codexConnectionStatus(app.getPath('temp'), file);
});
ipcMain.handle('codex:install-guide', async event => {
  if (!appFrame(event)) return;
  await shell.openExternal('https://developers.openai.com/codex/cli');
});
ipcMain.handle('codex:sign-in', async event => {
  if (!appFrame(event) || codexLogin) return 'unavailable';
  const controller = new AbortController();
  codexLogin = controller;
  try { return await signInCodex(app.getPath('temp'), await preferredCodex(), controller.signal); }
  catch { return 'unavailable'; }
  finally { if (codexLogin === controller) codexLogin = null; }
});
ipcMain.handle('codex:cancel-sign-in', event => {
  if (appFrame(event)) codexLogin?.abort();
});
ipcMain.handle('codex:models', event => event.sender === win?.webContents && event.senderFrame === win.webContents.mainFrame
  ? codexModels() : []);
ipcMain.handle('codex:run', async (event, request) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return { ok: false, message: 'The request came from a different window.' };
  const requestId = typeof request?.requestId === 'string' ? request.requestId : '';
  if (requestId && codexRequests.has(requestId)) return { ok: false, message: 'This task is already running.' };
  const controller = new AbortController();
  if (requestId) codexRequests.set(requestId, controller);
  try {
    let folder = request?.folder;
    if (!folder && request?.projectId) {
      await saveQueue;
      folder = await files().directoryFor(request.graphId || request.projectId).catch(() => null);
    }
    const artifact = await runCodex(join(app.getPath('userData'), 'codex'), { ...request, folder }, {
      executablePath:await preferredCodex(),
      signal: controller.signal,
      async approve({ title, details }, signal) {
        if (!win || win.isDestroyed() || signal.aborted) return false;
        const answer = await dialog.showMessageBox(win, {
          type:'question', title:'Codex permission request', message:title, detail:details,
          buttons:['Deny', 'Allow once'], defaultId:0, cancelId:0, signal
        });
        return !signal.aborted && answer.response === 1;
      },
      report: requestId ? update => {
        if (!event.sender.isDestroyed()) event.sender.send('codex:progress', { requestId, update });
      } : undefined
    });
    registerArtifactMedia(artifact.artifact);
    return { ok: true, ...artifact };
  } catch (error) {
    if (error instanceof CodexError) return { ok: false, code: error.code, message: error.message };
    console.error('Orbit Codex runtime error', error?.code || error?.name);
    return { ok: false, message: 'Could not start Codex or read its result.' };
  } finally {
    if (requestId) codexRequests.delete(requestId);
  }
});
ipcMain.handle('codex:cancel', (event, requestId) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return false;
  const controller = codexRequests.get(requestId);
  if (!controller) return false;
  controller.abort();
  return true;
});

ipcMain.handle('workspace:load', async () => {
  try {
    const raw = await readFile(statePath(), 'utf8');
    let state;
    try { state = JSON.parse(raw); }
    catch { return raw; }
    if (state?.version === 1 && Array.isArray(state.projects)) return (await saveWorkspace(state)).raw;
    return raw;
  }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
});
ipcMain.handle('workspace:save', async (event, data) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return null;
  if (typeof data !== 'string' || data.length > 50_000_000) throw new Error('Invalid workspace size');
  const state = JSON.parse(data);
  const { updates, missing, failed } = await saveWorkspace(state);
  return { updates, missing, failed };
});
ipcMain.handle('workspace:open-graph-folder', async (event, id) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame || typeof id !== 'string') return false;
  await saveQueue;
  const path = await files().directoryFor(id);
  if (!path) return false;
  return !(await shell.openPath(path));
});
ipcMain.handle('workspace:reveal-node-file', async (event, graphId, nodeId, slot) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame
    || typeof graphId !== 'string' || typeof nodeId !== 'string'
    || typeof slot !== 'string'
    || !/^(?:text|reference|artifact|legacy-text|legacy-image|(?:result|list):(?:0|[1-9]\d{0,8}))$/.test(slot)) return false;
  await saveQueue;
  const path = await files().fileFor(graphId, nodeId, slot);
  if (!path) return false;
  shell.showItemInFolder(path);
  return true;
});
ipcMain.handle('workspace:trash-folders', async (event, keys) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame || !Array.isArray(keys) ||
    !keys.every(key => typeof key === 'string' && /^(graph|project-root|project-folder|folder):[^/\\]+$/.test(key))) {
    throw new Error('Invalid Orbit folders.');
  }
  const deletion = saveQueue.then(() => files().trashDirectories(keys, folder => shell.trashItem(folder)));
  saveQueue = deletion.catch(() => {});
  return deletion;
});
ipcMain.handle('workspace:pick-folder', async () => {
  const result = await dialog.showOpenDialog(win, { title: 'Project working folder', properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle('workspace:pick-project-location', async event => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return null;
  const result = await dialog.showOpenDialog(win, { title:'Choose where to create the project folder',
    defaultPath:app.getPath('documents'), properties:['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});

async function inspectLocalPath(event, filePath) {
  if (event.sender !== win?.webContents || typeof filePath !== 'string'
    || !isAbsolute(filePath) || /^[\\/]{2}/.test(filePath) || filePath.includes('\0')) {
    throw new Error('Enter an absolute path to a local file or folder.');
  }
  let info;
  try {
    info = await stat(filePath);
  } catch {
    throw new Error('The file or folder was not found.');
  }
  if (!info.isFile() && !info.isDirectory()) throw new Error('This path cannot be added.');
  const kind = info.isDirectory() ? 'project' : mediaType(filePath)?.kind || 'file';
  const artifact = { kind, name: basename(filePath) || filePath, path: filePath };
  registerMedia(artifact);
  return artifact;
}

ipcMain.handle('workspace:inspect-path', inspectLocalPath);

const imageTypes = { '.png':'png', '.jpg':'jpeg', '.jpeg':'jpeg', '.webp':'webp', '.gif':'gif', '.bmp':'bmp' };
ipcMain.handle('workspace:clipboard-files', async event => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return { artifacts:[], failed:0 };
  const paths = await readClipboardFilePaths();
  const results = await Promise.allSettled(paths.map(async path => {
    const artifact = await inspectLocalPath(event, path);
    const format = imageTypes[extname(path).toLowerCase()];
    if (artifact.kind !== 'file' || !format || (await stat(path)).size > 15 * 1024 * 1024) return artifact;
    const bytes = await readFile(path);
    return { ...artifact, kind:'image', image:`data:image/${format};base64,${bytes.toString('base64')}` };
  }));
  return { artifacts:results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []),
    failed:results.filter(result => result.status === 'rejected').length };
});

ipcMain.handle('workspace:import-clipboard-file', async (event, name, bytes) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame ||
    typeof name !== 'string' || !(bytes instanceof Uint8Array)) throw new Error('Could not import the clipboard file.');
  const filename = basename(name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')).slice(0, 150).replace(/[. ]+$/, '') || 'Clipboard file';
  const safeFilename = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(filename) ? `_${filename}` : filename;
  const folder = join(app.getPath('userData'), 'clipboard-imports', randomUUID());
  const path = join(folder, safeFilename);
  await mkdir(folder, { recursive:true });
  await writeFile(path, bytes, { flag:'wx' });
  return inspectLocalPath(event, path);
});
ipcMain.handle('workspace:pick-media', async (event, kind) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return null;
  const extensions = mediaExtensions(kind);
  if (!extensions.length) return null;
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: kind === 'audio' ? 'Choose an audio file' : 'Choose a video file',
    properties: ['openFile'],
    filters: [{ name: kind === 'audio' ? 'Audio' : 'Video', extensions }]
  });
  return canceled ? null : inspectLocalPath(event, filePaths[0]);
});
ipcMain.handle('workspace:media-source', (event, path) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return null;
  return mediaSource(path);
});
ipcMain.handle('workspace:artifact-action', async (event, action, filePath) => {
  const artifact = await inspectLocalPath(event, filePath);
  if (action === 'open' && artifact.kind !== 'file') {
    const error = await shell.openPath(artifact.path);
    if (error) throw new Error(artifact.kind === 'project' ? 'Could not open the folder.' : 'Could not open the media file.');
    return true;
  }
  if (action === 'reveal' && artifact.kind !== 'project') {
    shell.showItemInFolder(artifact.path);
    return true;
  }
  if (action === 'save' && artifact.kind !== 'project') {
    const { canceled, filePath: destination } = await dialog.showSaveDialog(win, {
      title: 'Save a copy', defaultPath: artifact.name
    });
    if (canceled || !destination) return false;
    if (resolve(destination).toLowerCase() !== resolve(artifact.path).toLowerCase()) {
      await copyFile(artifact.path, destination);
    }
    return true;
  }
  throw new Error('This action is not available for this node.');
});

function createWindow() {
  win = new BrowserWindow({
    title: 'Agent Workflow', width: 1500, height: 940, minWidth: 940, minHeight: 600,
    backgroundColor: '#000000', autoHideMenuBar: true,
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#000000', symbolColor: '#cccccc', height: 30 },
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.loadFile(join(__dirname, '..', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
}
app.whenReady().then(() => {
  protocol.handle('orbit-media', serveMedia);
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('before-quit', stopCodex);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
