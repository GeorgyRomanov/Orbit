const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, protocol, safeStorage, shell, Tray } = require('electron');
const { basename, extname, isAbsolute, join, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');
const { copyFile, readFile, writeFile, rename, mkdir, stat } = require('node:fs/promises');
const { CodexError, codexAvailable, codexConnectionStatus, codexModels, runCodex, signInCodex, stopCodex } = require('./codex.cjs');
const { isOpenCodePath, openCodeCatalog, openCodeConnectionStatus, runOpenCode } = require('./opencode.cjs');
const { isCopilotPath, copilotCatalog, copilotConnectionStatus, runCopilot, signInCopilot } = require('./copilot.cjs');
const { checkServer, runServerAgent, serverCatalog, serverProviders, serverUrl } = require('./agent-servers.cjs');
const { antigravityAccountStatus, isStreamAgentPath, openAntigravitySignIn, runStreamAgent,
  streamAgentCatalog, streamAgents, streamAgentStatus } = require('./stream-agents.cjs');
const { mediaType, mediaExtensions, registerMedia, mediaSource, serveMedia } = require('./media.cjs');
const { ProjectFiles } = require('./project-files.cjs');
const { readClipboardFilePaths } = require('./clipboard-files.cjs');
app.commandLine.appendSwitch('lang', 'en-US');
const profile = app.getPath('userData');
const oldProfile = !app.commandLine.hasSwitch('user-data-dir') && !existsSync(join(profile, 'workspace.json'))
  ? ['Orbit Agent Workflow', 'agent-workflow-frontend'].map(name => join(app.getPath('appData'), name))
    .find(path => existsSync(join(path, 'workspace.json')))
  : undefined;
if (oldProfile) app.setPath('userData', oldProfile);
if (process.platform === 'win32') app.setAppUserModelId('Apsis');
protocol.registerSchemesAsPrivileged([{
  scheme: 'orbit-media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
}]);

let win;
let tray;
let saveQueue = Promise.resolve();
const codexRequests = new Map();
let codexLogin;
let copilotLogin;
const codexExecutableFile = () => join(app.getPath('userData'), 'codex-executable.txt');
const preferredCodex = () => readFile(codexExecutableFile(), 'utf8').then(text => text.trim(), () => '');
const openCodeExecutableFile = () => join(app.getPath('userData'), 'opencode-executable.txt');
const preferredOpenCode = () => readFile(openCodeExecutableFile(), 'utf8').then(text => text.trim(), () => '');
const copilotExecutableFile = () => join(app.getPath('userData'), 'copilot-executable.txt');
const preferredCopilot = () => readFile(copilotExecutableFile(), 'utf8').then(text => text.trim(), () => '');
const nativeAgents = new Map([
  ['Codex', { run:runCodex, executable:preferredCodex, storage:'codex' }],
  ['OpenCode', { run:runOpenCode, executable:preferredOpenCode, storage:'opencode' }],
  ['GitHub Copilot', { run:runCopilot, executable:preferredCopilot, storage:'copilot' }]
]);
const appFrame = event => event.sender === win?.webContents && event.senderFrame === win.webContents.mainFrame;
const statePath = () => join(app.getPath('userData'), 'workspace.json');
const projectRoot = () => join(app.getPath('documents'), oldProfile ? 'Orbit Projects' : 'Apsis Projects');
let projectFiles;
const files = () => projectFiles ||= new ProjectFiles(projectRoot(),
  join(app.getPath('userData'), 'project-files-index.json'));

const serverConfigPath = provider => join(app.getPath('userData'), `${serverProviders.get(provider).key}-server.json`);
async function readServerConfig(provider) {
  const file = await readFile(serverConfigPath(provider), 'utf8').catch(() => '');
  if (!file) return { url:serverProviders.get(provider).url, token:'' };
  try {
    const saved = JSON.parse(file);
    const url = serverUrl(saved.url);
    if (!url) throw new Error('Invalid server URL');
    const token = saved.token ? safeStorage.decryptString(Buffer.from(saved.token, 'base64')) : '';
    return { url, token };
  } catch { return { url:serverProviders.get(provider).url, token:'' }; }
}

for (const [provider, spec] of serverProviders) {
  nativeAgents.set(provider, { storage:spec.key,
    run:async (root, request, options) => runServerAgent(root, request, { ...options, config:await readServerConfig(provider) }) });
}

async function agentFolder(request) {
  if (request?.folder || !request?.projectId) return request?.folder;
  await saveQueue;
  return files().directoryFor(request.graphId || request.projectId).catch(() => null);
}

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
      console.error('Apsis project files error', error?.code || error?.name);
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
function registerCliConnection(channel, label, preferred, executableFile, isCliPath, check) {
  ipcMain.handle(`${channel}:connection-status`, async event => appFrame(event) ? check(await preferred()) : 'unavailable');
  ipcMain.handle(`${channel}:locate`, async event => {
    if (!appFrame(event)) return null;
    const { canceled, filePaths:[file] } = await dialog.showOpenDialog(win, {
      title:`Locate ${label} CLI`, properties:['openFile'], filters:[{ name:`${label} executable`, extensions:['exe'] }]
    });
    if (canceled || !file) return null;
    if (!isCliPath(file)) return 'invalid';
    const status = await check(file, true);
    if (status === 'ready') {
      await mkdir(app.getPath('userData'), { recursive:true });
      await writeFile(executableFile(), file, 'utf8');
    }
    return status;
  });
}
registerCliConnection('opencode', 'OpenCode', preferredOpenCode, openCodeExecutableFile, isOpenCodePath, openCodeConnectionStatus);
registerCliConnection('copilot', 'GitHub Copilot', preferredCopilot, copilotExecutableFile, isCopilotPath, copilotConnectionStatus);
for (const [provider, spec] of streamAgents) {
  const executableFile = () => join(app.getPath('userData'), `${spec.key}-executable.txt`);
  const preferred = () => readFile(executableFile(), 'utf8').then(text => text.trim(), () => '');
  registerCliConnection(spec.key, provider, preferred, executableFile,
    file => isStreamAgentPath(provider, file), (path, only) => streamAgentStatus(provider, path, only));
  nativeAgents.set(provider, { run:runStreamAgent, executable:preferred, storage:spec.key });
  ipcMain.handle(`${spec.key}:guide`, async (event, page) => {
    if (appFrame(event)) await shell.openExternal(page === 'providers' ? spec.auth : spec.guide);
  });
  ipcMain.handle(`${spec.key}:catalog`, async event => {
    if (!appFrame(event)) return null;
    return streamAgentCatalog(provider, app.getPath('temp'), await preferred()).catch(() => null);
  });
  if (provider === 'Antigravity') {
    ipcMain.handle('antigravity:account-status', async event => appFrame(event)
      ? antigravityAccountStatus(app.getPath('temp'), await preferred()) : 'unavailable');
    ipcMain.handle('antigravity:open-sign-in', async event => appFrame(event)
      && openAntigravitySignIn(app.getPath('temp'), await preferred()).catch(() => false));
  }
}

ipcMain.handle('opencode:catalog', async (event, request) => {
  if (!appFrame(event)) return null;
  const folder = await agentFolder(request);
  return openCodeCatalog(folder || app.getPath('temp'), await preferredOpenCode()).catch(() => null);
});
ipcMain.handle('opencode:guide', async (event, page) => {
  if (!appFrame(event)) return;
  await shell.openExternal(page === 'providers' ? 'https://opencode.ai/docs/providers/' : 'https://opencode.ai/docs/');
});
ipcMain.handle('copilot:guide', async event => {
  if (appFrame(event)) await shell.openExternal('https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli');
});
ipcMain.handle('copilot:catalog', async (event, model) => {
  if (!appFrame(event)) return null;
  return copilotCatalog(app.getPath('temp'), await preferredCopilot(), model).catch(() => null);
});
ipcMain.handle('copilot:sign-in', async event => {
  if (!appFrame(event) || copilotLogin) return 'unavailable';
  const controller = new AbortController();
  copilotLogin = controller;
  try { return await signInCopilot(app.getPath('temp'), await preferredCopilot(), controller.signal); }
  catch { return 'unavailable'; }
  finally { copilotLogin = undefined; }
});
ipcMain.handle('copilot:cancel-sign-in', event => { if (appFrame(event)) copilotLogin?.abort(); });
ipcMain.handle('agent-server:status', async (event, provider) => {
  if (!appFrame(event) || !serverProviders.has(provider)) return 'unavailable';
  return checkServer(provider, await readServerConfig(provider));
});
ipcMain.handle('agent-server:config', async (event, provider) => {
  if (!appFrame(event) || !serverProviders.has(provider)) return null;
  const config = await readServerConfig(provider);
  return { url:config.url, hasToken:Boolean(config.token) };
});
ipcMain.handle('agent-server:save', async (event, provider, value) => {
  if (!appFrame(event) || !serverProviders.has(provider)) return 'unavailable';
  const url = serverUrl(value?.url);
  const enteredToken = typeof value?.token === 'string' ? value.token.trim() : '';
  if (!url || enteredToken.length > 4096 || /[\r\n\0]/.test(enteredToken)) return 'invalid';
  const previous = await readServerConfig(provider);
  const token = enteredToken || (url === previous.url ? previous.token : '');
  if (token && !safeStorage.isEncryptionAvailable()) return 'secure-storage-unavailable';
  const record = { url, token:token ? safeStorage.encryptString(token).toString('base64') : '' };
  await mkdir(app.getPath('userData'), { recursive:true });
  const path = serverConfigPath(provider);
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(record), 'utf8');
  await rename(temp, path);
  return checkServer(provider, { url, token });
});
ipcMain.handle('agent-server:catalog', async (event, provider) => {
  if (!appFrame(event) || !serverProviders.has(provider)) return [];
  return serverCatalog(provider, await readServerConfig(provider)).catch(() => []);
});
ipcMain.handle('agent-server:guide', async (event, provider) => {
  if (appFrame(event) && serverProviders.has(provider)) await shell.openExternal(serverProviders.get(provider).guide);
});
ipcMain.handle('codex:models', event => event.sender === win?.webContents && event.senderFrame === win.webContents.mainFrame
  ? codexModels() : []);
ipcMain.handle('codex:run', async (event, request) => {
  if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return { ok: false, message: 'The request came from a different window.' };
  const agent = nativeAgents.get(request?.provider);
  if (!agent) return { ok:false, code:'unavailable', message:'This agent is not connected yet.' };
  const requestId = typeof request?.requestId === 'string' ? request.requestId : '';
  if (requestId && codexRequests.has(requestId)) return { ok: false, message: 'This task is already running.' };
  const controller = new AbortController();
  if (requestId) codexRequests.set(requestId, controller);
  try {
    const folder = await agentFolder(request);
    const artifact = await agent.run(join(app.getPath('userData'), agent.storage), { ...request, folder }, {
      executablePath:await agent.executable?.(),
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
    console.error('Apsis agent runtime error', error?.code || error?.name);
    return { ok: false, message: 'Could not start the agent or read its result.' };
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

ipcMain.handle('workspace:default-project-location', event => appFrame(event) ? projectRoot() : null);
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
    throw new Error('Invalid Apsis folders.');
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

function appIcon() {
  return nativeImage.createFromBuffer(readFileSync(join(__dirname, '..', 'assets', 'icons', 'apsis.png')));
}

function createWindow() {
  win = new BrowserWindow({
    title: 'Apsis', icon: appIcon(), width: 1500, height: 940, minWidth: 940, minHeight: 600,
    backgroundColor: '#000000', autoHideMenuBar: true,
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#000000', symbolColor: '#cccccc', height: 30 },
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.loadFile(join(__dirname, '..', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.on('closed', () => { win = null; });
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
app.whenReady().then(() => {
  protocol.handle('orbit-media', serveMedia);
  createWindow();
  if (process.platform === 'win32') {
    tray = new Tray(appIcon().resize({ width:32, height:32 }));
    tray.setToolTip('Apsis');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label:'Open Apsis', click:showWindow },
      { role:'quit', label:'Quit Apsis' }
    ]));
    tray.on('click', showWindow);
  }
  app.on('activate', showWindow);
});
app.on('before-quit', () => {
  stopCodex();
  tray?.destroy();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
