const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  loadState: () => ipcRenderer.invoke('workspace:load'),
  saveState: (data) => ipcRenderer.invoke('workspace:save', data),
  openGraphFolder: id => ipcRenderer.invoke('workspace:open-graph-folder', id),
  revealNodeFile: (graphId, nodeId, slot) => ipcRenderer.invoke('workspace:reveal-node-file', graphId, nodeId, slot),
  trashFolders: keys => ipcRenderer.invoke('workspace:trash-folders', keys),
  pickFolder: () => ipcRenderer.invoke('workspace:pick-folder'),
  pickProjectLocation: () => ipcRenderer.invoke('workspace:pick-project-location'),
  codexAvailable: () => ipcRenderer.invoke('codex:available'),
  codexConnectionStatus: () => ipcRenderer.invoke('codex:connection-status'),
  locateCodex: () => ipcRenderer.invoke('codex:locate'),
  openCodexInstallGuide: () => ipcRenderer.invoke('codex:install-guide'),
  signInCodex: () => ipcRenderer.invoke('codex:sign-in'),
  cancelCodexSignIn: () => ipcRenderer.invoke('codex:cancel-sign-in'),
  codexModels: () => ipcRenderer.invoke('codex:models'),
  runCodex: (request, onProgress) => {
    if (typeof onProgress !== 'function') return ipcRenderer.invoke('codex:run', request);
    const listener = (_event, { requestId, update }) => {
      if (requestId === request.requestId) onProgress(update);
    };
    ipcRenderer.on('codex:progress', listener);
    return ipcRenderer.invoke('codex:run', request).finally(() => ipcRenderer.removeListener('codex:progress', listener));
  },
  cancelCodex: requestId => ipcRenderer.invoke('codex:cancel', requestId),
  pathForFile: file => webUtils.getPathForFile(file),
  inspectPath: path => ipcRenderer.invoke('workspace:inspect-path', path),
  clipboardFiles: () => ipcRenderer.invoke('workspace:clipboard-files'),
  importClipboardFile: (name, bytes) => ipcRenderer.invoke('workspace:import-clipboard-file', name, bytes),
  pickMedia: kind => ipcRenderer.invoke('workspace:pick-media', kind),
  mediaSource: path => ipcRenderer.invoke('workspace:media-source', path),
  artifactAction: (action, path) => ipcRenderer.invoke('workspace:artifact-action', action, path)
});
