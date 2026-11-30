const { contextBridge, ipcRenderer, webUtils } = require('electron');
const agentProgress = new Map();
let updateListener;

ipcRenderer.on('codex:progress', (_event, { requestId, update }) => agentProgress.get(requestId)?.(update));
ipcRenderer.on('updates:status', (_event, status) => updateListener?.(status));

function runAgent(request, onProgress) {
  if (typeof onProgress !== 'function') return ipcRenderer.invoke('codex:run', request);
  const { requestId } = request;
  agentProgress.set(requestId, onProgress);
  return ipcRenderer.invoke('codex:run', request).finally(() => {
    if (agentProgress.get(requestId) === onProgress) agentProgress.delete(requestId);
  });
}

async function cancelAgent(requestId) {
  const accepted = await ipcRenderer.invoke('codex:cancel', requestId);
  if (accepted) agentProgress.delete(requestId);
  return accepted;
}

contextBridge.exposeInMainWorld('desktop', {
  updateStatus: () => ipcRenderer.invoke('updates:status'),
  checkUpdates: () => ipcRenderer.invoke('updates:check'),
  applyUpdate: () => ipcRenderer.invoke('updates:apply'),
  scheduleUpdate: () => ipcRenderer.invoke('updates:schedule'),
  onUpdateStatus: listener => { updateListener = listener; },
  loadState: () => ipcRenderer.invoke('workspace:load'),
  saveState: (data) => ipcRenderer.invoke('workspace:save', data),
  storeWorkspacePreview: (data) => ipcRenderer.invoke('workspace:store-preview', data),
  defaultProjectLocation: () => ipcRenderer.invoke('workspace:default-project-location'),
  openGraphFolder: id => ipcRenderer.invoke('workspace:open-graph-folder', id),
  revealNodeFile: (graphId, nodeId, slot) => ipcRenderer.invoke('workspace:reveal-node-file', graphId, nodeId, slot),
  trashFolders: keys => ipcRenderer.invoke('workspace:trash-folders', keys),
  pickFolder: () => ipcRenderer.invoke('workspace:pick-folder'),
  pickProjectLocation: () => ipcRenderer.invoke('workspace:pick-project-location'),
  shareProject: (snapshot, mode) => ipcRenderer.invoke('workspace:share-project', snapshot, mode),
  previewProjectShare: snapshot => ipcRenderer.invoke('workspace:preview-share', snapshot),
  importProject: path => ipcRenderer.invoke('workspace:import-project', path),
  codexAvailable: () => ipcRenderer.invoke('codex:available'),
  codexConnectionStatus: () => ipcRenderer.invoke('codex:connection-status'),
  locateCodex: () => ipcRenderer.invoke('codex:locate'),
  openCodexInstallGuide: () => ipcRenderer.invoke('codex:install-guide'),
  signInCodex: () => ipcRenderer.invoke('codex:sign-in'),
  cancelCodexSignIn: () => ipcRenderer.invoke('codex:cancel-sign-in'),
  openCodeConnectionStatus: () => ipcRenderer.invoke('opencode:connection-status'),
  openCodeCatalog: request => ipcRenderer.invoke('opencode:catalog', request),
  locateOpenCode: () => ipcRenderer.invoke('opencode:locate'),
  openOpenCodeGuide: page => ipcRenderer.invoke('opencode:guide', page),
  copilotConnectionStatus: () => ipcRenderer.invoke('copilot:connection-status'),
  copilotCatalog: model => ipcRenderer.invoke('copilot:catalog', model),
  locateCopilot: () => ipcRenderer.invoke('copilot:locate'),
  openCopilotGuide: () => ipcRenderer.invoke('copilot:guide'),
  signInCopilot: () => ipcRenderer.invoke('copilot:sign-in'),
  cancelCopilotSignIn: () => ipcRenderer.invoke('copilot:cancel-sign-in'),
  antigravityConnectionStatus: () => ipcRenderer.invoke('antigravity:connection-status'),
  antigravityAccountStatus: () => ipcRenderer.invoke('antigravity:account-status'),
  openAntigravitySignIn: () => ipcRenderer.invoke('antigravity:open-sign-in'),
  locateAntigravity: () => ipcRenderer.invoke('antigravity:locate'),
  openAntigravityGuide: page => ipcRenderer.invoke('antigravity:guide', page),
  antigravityCatalog: () => ipcRenderer.invoke('antigravity:catalog'),
  cursorConnectionStatus: () => ipcRenderer.invoke('cursor:connection-status'),
  locateCursor: () => ipcRenderer.invoke('cursor:locate'),
  openCursorGuide: page => ipcRenderer.invoke('cursor:guide', page),
  cursorCatalog: () => ipcRenderer.invoke('cursor:catalog'),
  agentServerStatus: provider => ipcRenderer.invoke('agent-server:status', provider),
  agentServerConfig: provider => ipcRenderer.invoke('agent-server:config', provider),
  saveAgentServer: (provider, config) => ipcRenderer.invoke('agent-server:save', provider, config),
  agentServerCatalog: provider => ipcRenderer.invoke('agent-server:catalog', provider),
  openAgentServerGuide: provider => ipcRenderer.invoke('agent-server:guide', provider),
  codexModels: () => ipcRenderer.invoke('codex:models'),
  runAgent,
  runCodex: runAgent,
  cancelCodex: cancelAgent,
  pathForFile: file => webUtils.getPathForFile(file),
  inspectPath: path => ipcRenderer.invoke('workspace:inspect-path', path),
  clipboardFiles: () => ipcRenderer.invoke('workspace:clipboard-files'),
  importClipboardFile: (name, bytes) => ipcRenderer.invoke('workspace:import-clipboard-file', name, bytes),
  pickMedia: kind => ipcRenderer.invoke('workspace:pick-media', kind),
  mediaSource: path => ipcRenderer.invoke('workspace:media-source', path),
  artifactAction: (action, path) => ipcRenderer.invoke('workspace:artifact-action', action, path)
});
