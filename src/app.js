import { createDotGrid, defaultDotSettings, normalizeDotSettings } from './dot-grid.js';
import { icon } from './icons.js';
import { alignNode } from './node-alignment.js';
import { separateNodes } from './node-separation.js';
import { isImageSource, nodeLabels, normalizeArtifact, outputKind, resultArtifact, resultItems } from './artifacts.js';
import { loadState, hydrateState, saveState, newProject, newNode, uid } from './store.js';
import { backend, setBackendAdapter, BackendCancelledError, BackendNotConnectedError } from './api.js';
import { syncMediaCards } from './media-player.js';
import { bindPanelSizes } from './panel-sizes.js';
import { executeSubspace, graphTree } from './subspaces.js';
import { bindEdgeCursor, findEdgeHit } from './edge-cursor.js';
import { applyUndo, captureFields, captureGeometry, indexedItems, rememberGeometry, rememberInsertion, rememberUndo, restoreIndexed } from './canvas-undo.js';
import { agentNumbers } from './agent-order.js';
import { agentCanReadLocalInputs, agentInputProblem, imageInputAsFile } from './agent-inputs.js';
import { acceptsListItem, appendListItem, extractListItem, isFeedList, isVisualMedia, prependListItems, removeListItem,
  resultListFields, shiftListItemEdges, standaloneListItem } from './result-list.js';
import { createListInsertion } from './list-insertion.js';

const esc = (value = '') => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const $ = (selector) => document.querySelector(selector);
const [desktopRaw, cachedCodexModels, defaultProjectLocation] = await Promise.all([
  window.desktop?.loadState?.().catch(() => null),
  window.desktop?.codexModels?.().catch(() => []) ?? [],
  window.desktop?.defaultProjectLocation?.().catch(() => null)
]);
const firstRun = window.desktop?.loadState ? desktopRaw == null : false;
const state = window.desktop?.loadState ? hydrateState(desktopRaw) : loadState();
let codexModels = cachedCodexModels;
if (firstRun && window.desktop?.codexConnectionStatus) state.codexSetup = 'pending';
const dom = {
  stage: $('#canvasStage'), surface: $('#canvasSurface'), nodes: $('#nodeLayer'), edges: $('#edgeLayer'), draft: $('#draftEdge'),
  chat: $('#chatMessages'), modal: $('#modalRoot'), toast: $('#toast'), windowStatus: $('#windowStatus')
};
const refreshEdgeCursor = bindEdgeCursor(dom.stage, $('#edgeCutCursor'));
const agentActivity = new WeakMap();
const activeAgentRuns = new WeakSet();
const chatAgentFilters = new WeakMap();
const liveChatStages = new WeakMap();
const builtInChatAgent = { id:'agent-codex', name:'Codex', provider:'Codex' };
const cliSetups = new Map([
  ['OpenCode', { id:'agent-opencode', check:'openCodeConnectionStatus', locate:'locateOpenCode', guide:'openOpenCodeGuide',
    setupAttribute:'data-opencode-setup', modalId:'openCodeSetupModal', filenames:'opencode.exe or opencode-cli.exe',
    setupLabel:'Set up a model' }],
  ['GitHub Copilot', { id:'agent-github-copilot', check:'copilotConnectionStatus', locate:'locateCopilot', guide:'openCopilotGuide',
    setupAttribute:'data-copilot-setup', modalId:'copilotSetupModal', filenames:'copilot.exe', signIn:'signInCopilot',
    setupLabel:'Sign in to GitHub' }],
  ['Antigravity', { id:'agent-antigravity', check:'antigravityConnectionStatus', locate:'locateAntigravity', guide:'openAntigravityGuide',
    setupAttribute:'data-antigravity-setup', modalId:'antigravitySetupModal', filenames:'agy.exe', catalog:'antigravityCatalog',
    guidedSignIn:true }],
  ['Cursor', { id:'agent-cursor', check:'cursorConnectionStatus', locate:'locateCursor', guide:'openCursorGuide',
    setupAttribute:'data-cursor-setup', modalId:'cursorSetupModal', filenames:'cursor-agent.exe or agent.exe', catalog:'cursorCatalog',
    setupLabel:'Sign-in guide' }]
]);
const availableClis = new Set();
const serverSetups = new Map([
  ['Hermes Agent', { id:'agent-hermes', fields:{ model:'Model', effort:'Reasoning', session:'Session' }, url:'http://127.0.0.1:8642' }],
  ['OpenClaw', { id:'agent-openclaw', fields:{ agent:'Agent', session:'Session' }, url:'http://127.0.0.1:18789' }]
]);
const availableServers = new Set();
const serverEndpoints = new Map();
const imageInputChoices = [{ value:'auto', label:'Attach to model' }, { value:'files', label:'Provide as files' }];
const serverCatalogs = new Map();
const serverSessions = [{ id:'', name:'New session' }, { id:'project', name:'Keep context' }];
const hermesEfforts = ['none','minimal','low','medium','high','xhigh','max','ultra'];
const claudeChoices = {
  model:[['','Default'],['sonnet','Sonnet'],['opus','Opus'],['haiku','Haiku'],['fable','Fable']],
  effort:[['','Default'],['low','Low'],['medium','Medium'],['high','High'],['xhigh','Very high'],['max','Maximum'],['ultracode','Ultracode']],
  permissions:[['','Default'],['acceptEdits','Accept edits'],['plan','Plan'],['auto','Auto'],['dontAsk','Don’t ask']]
};
const claudeLabels = { model:'Model', effort:'Reasoning', permissions:'Permission mode' };
const agentPickerSelectors = '[data-agent-choice], [data-codex-model], [data-codex-approval], [data-opencode-setting], [data-copilot-setting], [data-server-setting], [data-stream-setting], [data-claude-setting], #inspectAgent';
const openCodeCatalogs = new WeakMap();
const copilotCatalogs = new Map();
const openCodeModes = [{ id:'build', name:'Build' }, { id:'plan', name:'Plan' }];
const copilotModes = [{ id:'', name:'Default' }, { id:'interactive', name:'Agent' }, { id:'plan', name:'Plan' }];
const copilotPermissions = [{ id:'', name:'CLI defaults' }, { id:'assisted', name:'Assisted' }];
const copilotLabels = { model:'Model', mode:'Mode', effort:'Reasoning', permissions:'Permissions' };
const streamFields = new Map([
  ['Antigravity', { model:'Model', mode:'Mode', effort:'Reasoning', agent:'Agent profile', sandbox:'Sandbox' }],
  ['Cursor', { model:'Model', mode:'Mode' }]
]);
const streamCatalogs = new Map();
const streamModes = {
  Antigravity:[['','CLI default'],['auto','Auto'],['plan','Plan'],['accept-edits','Accept edits']],
  Cursor:[['','Agent'],['plan','Plan'],['ask','Ask']]
};
const expandedFeedTexts = new WeakSet();
const mediaItemKeys = new WeakMap();
let mediaItemCount = 0;
const resultRequests = new WeakMap();
const activityLabels = {
  idle: 'Idle', running: 'Working…', complete: 'Complete',
  disconnected: 'Agent not connected', failed: 'Task failed', stopped: 'Stopped', interrupted: 'Interrupted'
};
const reasoningLabels = {
  '': 'Default', none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium',
  high: 'High', xhigh: 'Very high', max: 'Maximum', ultra: 'Ultra'
};
const approvalModes = { ask:'Ask for permission', auto:'Approve for me', custom:'Custom' };
const permissionChoices = [
  { key:'sandbox', label:'Sandbox', options:{ 'workspace-write':'Workspace write', 'read-only':'Read-only' } },
  { key:'policy', label:'When to ask', options:{ 'on-request':'When needed', untrusted:'Untrusted commands', never:'Never' } },
  { key:'reviewer', label:'Reviewer', options:{ user:'Ask me', auto_review:'Automatic review' } }
];
let selection = null;
let selectedNodes = new Set();
let selectedList = null;
let pointerMode = null;
let lastCanvasPoint = null;
const dotGrid = createDotGrid($('#dotGrid'), dom.stage, state.dotGrid);
let toastTimeout = null;
let contextMenu = null;
let contextMenuAnchor = null;
let dictation = null;
let voiceInterval = null;
let pendingFiles = [];
let codexConnected = false;
let clipboardNode = null;
let nativePaste = null;

const rootProject = () => state.projects.find(p => p.id === state.activeProjectId) || state.projects[0];
const project = () => state.activeSubspaceId
  ? [...graphTree(rootProject())].find(graph => graph.id === state.activeSubspaceId) || rootProject()
  : rootProject();
const graphOwner = graph => state.projects.find(root => [...graphTree(root)].includes(graph));
const containsGraph = graph => Boolean(graphOwner(graph));
const currentNode = () => project()?.nodes.find(n => n.id === selection);
let saveTimer = null;
let lastStorageWarning = '';
function updateFilePaths(updates) {
  if (!updates?.length) return;
  const graphs = new Map(state.projects.flatMap(root => [...graphTree(root)]).map(graph => [graph.id, graph]));
  for (const { graphId, nodeId, slot, from, to } of updates) {
    const node = graphs.get(graphId)?.nodes.find(item => item.id === nodeId);
    if (!node) continue;
    if (slot === 'reference') {
      if (node.imagePath === from) node.imagePath = to;
    } else {
      const [kind, value] = slot.split(':');
      const index = Number(value);
      const target = kind === 'list' ? node.artifact?.items?.[index]
        : kind === 'result' || kind === 'image'
          ? (node.results?.[index] || node.images?.[index] || (index === 0 ? node.artifact : null)) : node.artifact;
      if (target && target.path === from) target.path = to;
    }
  }
}

async function saveDesktop() {
  clearTimeout(saveTimer);
  try {
    const report = await window.desktop.saveState(JSON.stringify(state));
    updateFilePaths(report?.updates);
    const warning = report?.failed ? 'Could not update the project folders.'
      : report?.missing ? 'Some files could not be saved in their project folder.' : '';
    if (warning && warning !== lastStorageWarning) toast(warning);
    lastStorageWarning = warning;
    return true;
  } catch { toast('Could not save the project to disk.'); return false; }
}

function persist(immediate = false) {
  if (window.desktop?.saveState) {
    clearTimeout(saveTimer);
    if (immediate) void saveDesktop();
    else saveTimer = setTimeout(saveDesktop, 180);
  } else if (!saveState(state)) toast('Local storage is full or unavailable.');
}
function toast(message) { dom.toast.textContent = message; dom.toast.classList.remove('hidden'); clearTimeout(toastTimeout); toastTimeout = setTimeout(() => dom.toast.classList.add('hidden'), 3600); }
function injectIcons(root = document) { root.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); }); }

function renderWindowStatus() {
  const activity = agentActivity.get(project());
  const label = activityLabels[activity?.pending ? 'running' : activity?.outcome || 'idle'];
  if (dom.windowStatus.textContent !== label) dom.windowStatus.textContent = label;
}

async function trackAgentRequest(p, request) {
  let activity = agentActivity.get(p);
  if (!activity?.pending) {
    activity = { pending: 0, outcome: 'complete' };
    agentActivity.set(p, activity);
  }
  activity.pending++;
  if (project() === p) renderWindowStatus();
  try {
    return await request();
  } catch (error) {
    if (error instanceof BackendCancelledError) {
      if (activity.outcome === 'complete') activity.outcome = 'stopped';
    } else if (error instanceof BackendNotConnectedError) {
      if (activity.outcome !== 'failed') activity.outcome = 'disconnected';
    } else activity.outcome = 'failed';
    throw error;
  } finally {
    activity.pending--;
    if (project() === p) renderWindowStatus();
  }
}

function projectCanvasRow(graph, name, active, subspace = false) {
  return `<div class="project-row project-canvas-row${subspace ? ' subspace-row' : ''}${active ? ' active' : ''}">
    ${subspaceToggle(graph)}
    <button class="project-open" ${subspace ? 'data-subspace-id' : 'data-project-id'}="${esc(graph.id)}"
      ${subspace ? '' : `draggable="${state.projectFolders.length > 0}"`} ${active ? 'aria-current="page"' : ''}
      aria-label="${esc(name)}" title="${esc(name)}">
      <span class="project-dot" aria-hidden="true"></span><span class="project-name">${esc(name)}</span>
    </button>
    ${!subspace && !graph.mainName ? `<button class="icon-button project-menu" data-project-settings="${esc(graph.id)}"
      aria-label="Project settings ${esc(name)}" title="Project settings">${icon('dots')}</button>` : ''}
  </div>`;
}

function projectRow(p) {
  const active = p.id === state.activeProjectId && !state.activeSubspaceId;
  const canvas = `${projectCanvasRow(p, p.mainName || p.name, active)}${subspaceRows(p)}`;
  if (p.mainName) {
    return `<div class="project-tree project-directory">
      <div class="project-row"><button class="project-folder-toggle project-directory-toggle" type="button"
        data-project-root-toggle="${esc(p.id)}" aria-expanded="${!p.rootCollapsed}" title="${esc(p.name)}">
        <span class="project-folder-arrow">${icon('chevron')}</span>${icon('folder-outline')}<span class="project-folder-name">${esc(p.name)}</span>
      </button><button class="icon-button project-menu" data-project-settings="${esc(p.id)}" aria-label="Project settings" title="Project settings">${icon('dots')}</button></div>
      <div class="subspace-tree" ${p.rootCollapsed ? 'hidden' : ''}>
        ${canvas}${localFolderRows(p)}
      </div></div>`;
  }
  return `<div class="project-tree">${canvas}</div>`;
}

function subspaceToggle(graph) {
  if (!graph.nodes.some(node => node.type === 'subspace' && node.space)) return '';
  return `<button class="icon-button subspace-toggle" data-subspace-toggle="${esc(graph.id)}" aria-expanded="${!graph.subspacesCollapsed}"
    aria-label="Toggle subspaces">${icon('chevron')}</button>`;
}

function subspaceRows(graph) {
  if (graph.subspacesCollapsed) return '';
  const rows = graph.nodes.filter(node => node.type === 'subspace' && node.space).map(({ space }) =>
    `${projectCanvasRow(space, space.name, state.activeSubspaceId === space.id, true)}${subspaceRows(space)}`);
  return rows.length ? `<div class="subspace-tree project-canvas-children">${rows.join('')}</div>` : '';
}

function localFolderRows(project, parentId = null) {
  return (project.localFolders || []).filter(folder => (folder.parentId || null) === parentId).map(folder =>
    `<div class="project-folder">
      <button class="project-folder-toggle" type="button" data-local-folder="${esc(folder.id)}" data-local-project="${esc(project.id)}"
        aria-expanded="${!folder.collapsed}" title="${esc(folder.name)}">
        <span class="project-folder-arrow">${icon('chevron')}</span>${icon('folder-outline')}<span class="project-folder-name">${esc(folder.name)}</span></button>
      <div class="subspace-tree" ${folder.collapsed ? 'hidden' : ''}>${localFolderRows(project, folder.id)}</div></div>`).join('');
}

function renderProjectList() {
  const list = $('#projectList');
  const scrollTop = list.scrollTop;
  const groups = new Map(state.projectFolders.map(folder => [folder.id, []]));
  const atRoot = [];
  for (const p of state.projects) (groups.get(p.folderId) || atRoot).push(p);
  const folders = state.projectFolders.map(folder => {
    const id = esc(folder.id);
    return `<div class="project-folder" data-folder-drop="${id}">
      <button class="project-folder-toggle" type="button" data-project-folder="${id}" aria-expanded="${!folder.collapsed}"
        aria-controls="project-folder-${id}" aria-label="${esc(folder.name)}" title="${esc(folder.name)}">
        <span class="project-folder-arrow">${icon('chevron')}</span>${icon('folder-outline')}<span class="project-folder-name">${esc(folder.name)}</span>
      </button>
      <div class="project-folder-projects" id="project-folder-${id}" ${folder.collapsed ? 'hidden' : ''}>
        ${groups.get(folder.id).map(projectRow).join('')}
      </div>
    </div>`;
  }).join('');
  list.innerHTML = `${folders}<div class="project-root" data-folder-drop="">${atRoot.map(projectRow).join('')}</div>
    <div class="project-root-drop" data-folder-drop="">${icon('folder-outline')}<span>Outside folders</span></div>`;
  list.scrollTop = scrollTop;
}

function renderSidebar() {
  renderProjectList();
  renderAgentList();
  const root = rootProject(), graph = project();
  $('#breadcrumbProject').textContent = root === graph && !root.mainName ? root.name
    : `${root.name} / ${root === graph ? root.mainName : graph.name}`;
}

function renderAgentList() {
  $('#agentList').innerHTML = state.agents.map(a => {
    const cli = cliSetups.get(a.provider);
    const server = serverSetups.has(a.provider);
    const installed = cli && availableClis.has(a.provider);
    const connected = a.provider === 'Codex' ? codexConnected : cli ? installed && a.connection === 'connected'
      : server ? availableServers.has(a.provider) : a.connection === 'connected';
    const status = claudeDraft(a) ? 'Draft' : connected ? 'Connected' : installed ? 'CLI detected' : 'Awaiting connection';
    const title = `${a.name} · ${status}`;
    const markup = `
      ${providerIcon(a, 'agent-icon')}
      <span class="agent-name">${esc(a.name)}</span>
      <span class="agent-status${connected ? ' connected' : ''}"></span>`;
    const setup = a.provider === 'Codex' && window.desktop?.codexConnectionStatus ? 'data-codex-setup'
      : cli && window.desktop?.[cli.check] ? `data-cli-setup="${esc(a.provider)}" ${cli.setupAttribute}`
      : server && window.desktop?.agentServerConfig ? `data-agent-server-setup="${esc(a.provider)}"` : '';
    return setup
      ? `<button class="agent-row agent-setup-row" type="button" ${setup} title="${esc(title)}" aria-label="Set up ${esc(a.name)}">${markup}</button>`
      : `<div class="agent-row" title="${esc(title)}">${markup}</div>`;
  }).join('');
}

const nodeIcon = { prompt: 'node-text', text: 'node-text', reference: 'node-image', image: 'node-image',
  list: 'node-list', audio: 'node-audio', video: 'node-video', subspace: 'node-space', input: 'node-input',
  output: 'node-output', agent: 'chat-agent', result: 'chat-file', file: 'chat-file', project: 'folder-outline' };
const canvasStyle = getComputedStyle(dom.stage);
const AGENT_CARD_WIDTH = parseFloat(canvasStyle.getPropertyValue('--agent-card-width'));
const AGENT_CARD_HEIGHT = parseFloat(canvasStyle.getPropertyValue('--agent-card-height'));
const AUDIO_CARD_WIDTH = parseFloat(canvasStyle.getPropertyValue('--audio-card-width'));
const SUBSPACE_CARD_WIDTH = parseFloat(canvasStyle.getPropertyValue('--subspace-card-width'));
const NOTE_CARD_WIDTH = parseFloat(canvasStyle.getPropertyValue('--note-card-width'));
const NODE_CHIP_CENTER = parseFloat(canvasStyle.getPropertyValue('--node-chip-height')) / 2;
const IMAGE_CARD_WIDTH = 978;
const IMAGE_CARD_HEIGHT = 1080;
const VIDEO_CARD_WIDTH = 560;
const VIDEO_CARD_HEIGHT = 640;
const COMMENT_POINTER_DISTANCE = 18;
const COMMENT_POINTER_STEP = Math.PI / 4;
const COMMENT_POINTER_DEFAULT = 3;
const COMMENT_HEIGHT = parseFloat(canvasStyle.getPropertyValue('--comment-height'));
const NODE_CLIPBOARD_MIME = 'application/x-orbit-node';
const wireByPort = { input: 'result', output: 'result', data: 'text' };
const minCardSize = {
  prompt: { width: 180, height: 64 },
  note: { width: 200, height: 126 },
  reference: { width: 120, height: 80 },
  agent: { width: AGENT_CARD_WIDTH, height: AGENT_CARD_HEIGHT },
  list: { width: 190, height: 88 },
  audio: { width: 210, height: 112 },
  video: { width: 160, height: 100 },
  subspace: { width: SUBSPACE_CARD_WIDTH, height: AGENT_CARD_HEIGHT },
  result: { width: 120, height: 64 },
  file: { width: 170, height: 72 },
  project: { width: 170, height: 72 }
};
const resizeDirections = {
  n: [0, -1, 'ns-resize', 'top'],
  ne: [1, -1, 'nesw-resize', 'top right'],
  e: [1, 0, 'ew-resize', 'right'],
  se: [1, 1, 'nwse-resize', 'bottom right'],
  s: [0, 1, 'ns-resize', 'bottom'],
  sw: [-1, 1, 'nesw-resize', 'bottom left'],
  w: [-1, 0, 'ew-resize', 'left'],
  nw: [-1, -1, 'nwse-resize', 'top left']
};
const resizeFrameMarkup = `<div class="resize-frame">${Object.entries(resizeDirections)
  .map(([direction, [x, y, cursor, label]]) => `<button type="button"
    class="resize-handle resize-${direction} ${x && y ? 'resize-corner' : 'resize-side'}"
    data-resize-node="${direction}" aria-label="Resize from ${label}" ${direction === 'se' ? '' : 'tabindex="-1"'}
    style="--resize-cursor:${cursor}">${x && y ? icon('resize') : ''}</button>`)
  .join('')}</div>`;

function nodeTitle(node, artifact, ordinal) {
  if (node.type === 'subspace') return node.space?.name || nodeLabels.subspace;
  if (node.type === 'agent') return (node.customTitle && node.title) || (ordinal ? `${nodeLabels.agent} ${ordinal}` : nodeLabels.agent);
  if (node.customTitle && node.title) return node.title;
  if (artifact && (!node.title || node.title === nodeLabels.result)) return nodeLabels[artifact.kind];
  return node.title || nodeLabels[node.type];
}

function feedTextCard(node, artifact, index) {
  const open = expandedFeedTexts.has(artifact);
  const controls = `${node.id}-list-text-${index}`;
  return `<div class="node-card feed-text">
    <button type="button" class="feed-text-toggle" data-feed-toggle
      ${open ? `aria-expanded="true" aria-controls="${esc(controls)}" aria-label="Collapse text"` : ''}>
      <span class="feed-text-preview">${esc(artifact.text || 'Text…')}</span>${icon('chevron')}
    </button>
    <div class="feed-text-content" id="${esc(controls)}" data-feed-content ${open ? '' : 'hidden'}>
      ${artifact.editable ? `<textarea data-result-text="${index}" class="list-text-editor" aria-label="Text ${index + 1}" placeholder="Text…" spellcheck="false">${esc(artifact.text)}</textarea>`
        : `<div class="feed-text-full" tabindex="0">${esc(artifact.text)}</div>`}
    </div></div>`;
}

function nodeFileSlot(node, artifact) {
  if (node.type === 'prompt') return 'text';
  if (node.type === 'reference') return isImageSource(node.image) ? 'reference' : null;
  if (!artifact || artifact.kind === 'list') return null;
  if (node.type === 'result') return node.artifact ? 'result:0' : `legacy-${artifact.kind}`;
  return ['audio', 'video', 'file', 'project'].includes(node.type) ? 'artifact' : null;
}

function videoControls() {
  const action = (name, label, glyphs) => `<button type="button" class="video-control" data-video-${name}
    title="${label}" aria-label="${label}" disabled>${glyphs.map(icon).join('')}</button>`;
  return `<div class="video-toolbar" data-video-toolbar role="group" aria-label="Video controls">
    ${action('play', 'Play', ['play', 'pause'])}
    <div class="video-timeline">
      <input type="range" class="control-slider video-slider" min="0" max="1000" value="0" data-video-seek aria-label="Playback position" disabled>
      <span class="video-time"><span data-video-time>0:00</span><span class="video-total"> / <span data-video-duration>0:00</span></span></span>
    </div>
    <div class="video-volume">
      ${action('volume-button', 'Mute', ['volume', 'mute'])}
      <div class="video-volume-panel">
        <input type="range" class="control-slider video-slider" min="0" max="100" value="100" data-video-volume aria-label="Volume" disabled>
      </div>
    </div>
    ${action('fullscreen', 'Fullscreen', ['scan', 'fullscreen-exit'])}
  </div>`;
}

function mediaCard(node, artifact, item = null) {
  const isAudio = artifact.kind === 'audio';
  if (item !== null && !mediaItemKeys.has(artifact)) mediaItemKeys.set(artifact, ++mediaItemCount);
  const key = item === null ? 'node' : mediaItemKeys.get(artifact);
  const start = `<div class="node-card media-card ${artifact.kind}-card" data-drag-node="${esc(node.id)}"
    data-media-key="${esc(node.id)}:${key}" data-media-path="${esc(artifact.path)}">`;
  const error = `<div class="media-error hidden" data-media-error><span>Preview unavailable</span>
    <button type="button" class="secondary-button" data-artifact-action="open">Open file</button></div>`;
  if (!isAudio) return `${start}<div class="video-picture">
    <video preload="auto" playsinline aria-label="${esc(artifact.name)}"></video>${error}
  </div>${videoControls()}</div>`;
  const wave = '<svg viewBox="0 0 288 40" preserveAspectRatio="none" aria-hidden="true"><path d="M2 20h284"/></svg>';
  return `${start}<audio preload="metadata"></audio>
    <div class="audio-top"><span class="artifact-name" title="${esc(artifact.name)}">${esc(artifact.name)}</span>
      <button type="button" class="audio-play" data-audio-play aria-label="Play" disabled>${icon('play')}${icon('pause')}</button></div>
    <div class="audio-wave">${wave}<div class="audio-wave-played">${wave}</div>
      <input type="range" data-audio-seek min="0" max="1000" value="0" aria-label="Playback position" disabled></div>
    <div class="audio-time"><span data-audio-time>0:00</span><span data-audio-duration>0:00</span></div>${error}</div>`;
}

function providerGlyph(agent) {
  if (agent?.provider === 'Codex') return 'codex';
  if (agent?.provider === 'OpenCode') return 'opencode';
  if (agent?.provider === 'GitHub Copilot') return 'copilot';
  if (agent?.provider === 'Hermes Agent') return 'hermes';
  if (agent?.provider === 'OpenClaw') return 'openclaw';
  if (agent?.provider === 'Antigravity') return 'antigravity';
  if (agent?.provider === 'Cursor') return 'cursor';
  if (claudeDraft(agent)) return 'claude-code';
  return 'agent-in';
}

function claudeDraft(agent) { return ['Claude', 'Claude Code'].includes(agent?.provider); }

function providerIcon(agent, className) {
  const glyph = providerGlyph(agent);
  return `<span class="${className}${glyph !== 'agent-in' ? ` has-${glyph}` : ''}">${icon(glyph)}</span>`;
}

function pickerValue(label) {
  return `<span class="agent-picker-value">${esc(label)}</span>${icon('chevron')}`;
}

function providerSetting(attribute, key, label, value, disabled) {
  return `<button type="button" class="agent-setting agent-model agent-picker" ${attribute}="${key}"
    aria-haspopup="menu" aria-expanded="false"${disabled}><span class="agent-setting-label">${label}</span>${pickerValue(value)}</button>`;
}

function modelLabel(id) {
  if (id) return codexModels.find(model => model.id === id)?.name || id;
  return codexModels[0]?.name ? `Default · ${codexModels[0].name}` : 'Default';
}

function codexSettings(node, agent) {
  if (agent?.provider !== 'Codex') return undefined;
  const { model = '', effort = '', approveForMe, approvalMode, customPermissions } = node.codexSettings || {};
  const mode = Object.hasOwn(approvalModes, approvalMode) ? approvalMode : approveForMe === false ? 'custom' : 'auto';
  const defaults = { sandbox:'workspace-write', policy:approveForMe === false ? 'never' : 'on-request', reviewer:'user' };
  const permissions = Object.fromEntries(permissionChoices.map(({ key, options }) => [key,
    Object.hasOwn(options, customPermissions?.[key]) ? customPermissions[key] : defaults[key]]));
  return { model, effort, approvalMode:mode, customPermissions:permissions };
}

function openCodeSettings(node, agent) {
  if (agent?.provider !== 'OpenCode') return undefined;
  const { model = '', agent:mode = '', variant = '' } = node.openCodeSettings || {};
  return { model, agent:mode, variant };
}

function openCodeChoices(settings, catalog, key) {
  if (key === 'agent') return catalog?.agents || openCodeModes;
  if (key === 'model') return catalog?.models || [];
  const variants = catalog?.models.find(model => model.id === settings.model)?.variants || [];
  return variants.map(id => ({ id, name:id }));
}

function openCodeLabel(settings, catalog, key) {
  const value = settings[key];
  return value ? openCodeChoices(settings, catalog, key).find(choice => choice.id === value)?.name || value : 'Default';
}

function copilotSettings(node, agent) {
  if (agent?.provider !== 'GitHub Copilot') return undefined;
  const { model = '', mode = '', effort = '', permissions = '' } = node.copilotSettings || {};
  return { model, mode, effort, permissions };
}

function copilotChoices(key, catalog) {
  if (key === 'mode') return copilotModes;
  if (key === 'permissions') return copilotPermissions;
  const options = key === 'model' ? catalog?.models || []
    : (catalog?.efforts || []).map(id => ({ id, name:reasoningLabels[id] || id }));
  return [{ id:'', name:'Default' }, ...options];
}

function copilotLabel(settings, key, catalog) {
  const value = settings[key];
  if (!value && key === 'model' && catalog?.currentModel) {
    return `Default · ${catalog.models.find(model => model.id === catalog.currentModel)?.name || catalog.currentModel}`;
  }
  return copilotChoices(key, catalog).find(option => option.id === value)?.name || reasoningLabels[value] || value;
}

function serverSettings(node, agent) {
  if (!serverSetups.has(agent?.provider)) return undefined;
  const { model = '', effort = '', agent:target = '', session = '' } = node.serverSettings || {};
  return { model, effort, agent:target, session };
}

function serverChoices(key, catalog) {
  if (key === 'effort') return [{ id:'', name:'Default' }, ...hermesEfforts.map(id => ({ id, name:reasoningLabels[id] }))];
  if (key === 'session') return serverSessions;
  return [{ id:'', name:'Default' }, ...(catalog || [])];
}

function serverLabel(key, settings, catalog) {
  const value = settings[key];
  const entry = serverChoices(key, catalog).find(option => option.id === value);
  if (entry) return entry.name;
  if (key === 'model') {
    try { const [vendor, model] = JSON.parse(value); return `${model} · ${vendor}`; } catch { /* Use the stored ID. */ }
  }
  return value;
}

function settingsMenu(anchor, node, stateKey, key, base, options, extra = []) {
  const graph = project();
  openMenu([...options.map(option => ({
    icon:/permission/i.test(key) ? 'settings' : 'chat-agent', label:option.name, selected:base[key] === option.id,
    action:() => {
      if (base[key] === option.id) return;
      rememberUndo(graph, captureFields(node, [stateKey]));
      node[stateKey] = { ...base, [key]:option.id };
      persist();
      renderCanvas();
      const attribute = { serverSettings:'data-server-setting', streamSettings:'data-stream-setting', claudeSettings:'data-claude-setting' }[stateKey];
      nodeChip(node.id)?.closest('.node')?.querySelector(`[${attribute}="${key}"]`)?.focus({ preventScroll:true });
    }
  })), ...extra], 0, 0, anchor);
}

async function showServerPicker(anchor, node, agent, key) {
  const graph = project();
  const provider = agent?.provider;
  const settings = serverSettings(node, agent);
  if (!settings || anchor.getAttribute('aria-busy') === 'true') return;
  const usesCatalog = ['model','agent'].includes(key);
  let catalog = serverCatalogs.get(provider)?.items;
  if (usesCatalog && availableServers.has(provider) && Date.now() - (serverCatalogs.get(provider)?.time || 0) > 30000) {
    const label = anchor.querySelector('.agent-picker-value');
    anchor.setAttribute('aria-busy', 'true');
    label.textContent = 'Loading…';
    catalog = await window.desktop?.agentServerCatalog?.(provider).catch(() => []);
    if (catalog) serverCatalogs.set(provider, { items:catalog, time:Date.now() });
    label.textContent = serverLabel(key, settings, catalog);
    anchor.removeAttribute('aria-busy');
    if (!anchor.isConnected || graph !== project() || document.activeElement !== anchor) return;
  }
  const choices = serverChoices(key, catalog);
  if (!choices.some(choice => choice.id === settings[key])) choices.push({ id:settings[key], name:serverLabel(key, settings, catalog) });
  const extra = usesCatalog && !availableServers.has(provider)
    ? [{ icon:'settings', label:`Connect ${provider}`, selected:false, action:() => openServerSetup(provider) }] : [];
  settingsMenu(anchor, node, 'serverSettings', key, settings, choices, extra);
}

function showClaudePicker(anchor, node, key) {
  const choices = claudeChoices[key].map(([id,name]) => ({ id, name }));
  const settings = { model:'', effort:'', permissions:'', ...node.claudeSettings };
  settingsMenu(anchor, node, 'claudeSettings', key, settings, choices);
}

function streamSettings(node, agent) {
  if (!streamFields.has(agent?.provider)) return undefined;
  const { model = '', mode = '', effort = '', agent:profile = '', sandbox = '' } = node.streamSettings || {};
  return { model, mode, effort, agent:profile, sandbox };
}

function streamChoices(provider, key, catalog) {
  if (key === 'model' || key === 'agent') return [{ id:'', name:'Default' }, ...(catalog?.[key === 'model' ? 'models' : 'agents'] || [])];
  const options = key === 'mode' ? streamModes[provider] : key === 'effort'
    ? ['', 'low', 'medium', 'high', 'xhigh', 'max'].map(id => [id,reasoningLabels[id]])
    : [['','CLI default'],['enabled','Enabled']];
  return options.map(([id,name]) => ({ id, name }));
}

function streamLabel(provider, key, settings, catalog) {
  return streamChoices(provider, key, catalog).find(option => option.id === settings[key])?.name || settings[key];
}

function setStreamModel(node, settings, provider) {
  const graph = project();
  modal(`<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-header"><h2 id="modalTitle">${esc(provider)} model</h2>
      <button class="icon-button" type="button" data-close-modal aria-label="Close">${icon('close')}</button></div>
    <form id="streamModelForm"><label class="form-label" for="streamModelId">Model ID</label>
      <input id="streamModelId" class="form-input" autofocus value="${esc(settings.model)}" maxlength="156" />
      <div class="modal-actions"><button type="button" class="secondary-button" data-close-modal>Cancel</button>
        <button type="submit" class="header-button primary">Save</button></div>
    </form></div>`);
  const field = $('#streamModelId');
  field.addEventListener('input', () => field.setCustomValidity(''));
  $('#streamModelForm').addEventListener('submit', event => {
    event.preventDefault();
    const model = field.value.trim();
    if (model && !/^[a-z0-9][\w./:+-]{0,155}$/i.test(model)) {
      field.setCustomValidity('Enter a valid model ID.');
      field.reportValidity();
      return;
    }
    if (model !== settings.model) {
      rememberUndo(graph, captureFields(node, ['streamSettings']));
      node.streamSettings = { ...settings, model };
      persist();
      renderCanvas();
    }
    closeModal();
    nodeChip(node.id)?.closest('.node')?.querySelector('[data-stream-setting="model"]')?.focus({ preventScroll:true });
  });
}

async function showStreamPicker(anchor, node, agent, key) {
  const graph = project();
  const provider = agent?.provider;
  const settings = streamSettings(node, agent);
  if (!settings || anchor.getAttribute('aria-busy') === 'true') return;
  const usesCatalog = ['model','agent'].includes(key);
  let catalog = streamCatalogs.get(provider)?.data;
  if (usesCatalog && availableClis.has(provider) && Date.now() - (streamCatalogs.get(provider)?.at || 0) > 30000) {
    const field = anchor.querySelector('.agent-picker-value');
    anchor.setAttribute('aria-busy', 'true');
    field.textContent = 'Loading…';
    catalog = await window.desktop[cliSetups.get(provider).catalog]().catch(() => null);
    if (catalog) streamCatalogs.set(provider, { data:catalog, at:Date.now() });
    field.textContent = streamLabel(provider, key, settings, catalog);
    anchor.removeAttribute('aria-busy');
    if (!anchor.isConnected || graph !== project() || document.activeElement !== anchor) return;
  }
  const choices = streamChoices(provider, key, catalog);
  if (!choices.some(choice => choice.id === settings[key])) choices.push({ id:settings[key], name:settings[key] });
  const extra = usesCatalog && choices.length < 2 && window.desktop?.[cliSetups.get(provider).check]
    ? [{ icon:'settings', label:`Set up ${provider}`, selected:false, action:() => openCliSetup(provider) }] : [];
  if (key === 'model') extra.push({ icon:'settings', label:'Set model ID…', selected:false, action:() => setStreamModel(node, settings, provider) });
  settingsMenu(anchor, node, 'streamSettings', key, settings, choices, extra);
}

async function showCopilotPicker(anchor, node, agent, key) {
  const graph = project();
  const settings = copilotSettings(node, agent);
  if (!settings || anchor.getAttribute('aria-busy') === 'true') return;
  let catalog = copilotCatalogs.get(settings.model)?.data;
  if (['model','effort'].includes(key) && Date.now() - (copilotCatalogs.get(settings.model)?.at || 0) > 30000) {
    const value = anchor.querySelector('.agent-picker-value');
    anchor.setAttribute('aria-busy', 'true');
    value.textContent = 'Loading…';
    catalog = await window.desktop?.copilotCatalog?.(settings.model).catch(() => null);
    if (catalog) copilotCatalogs.set(settings.model, { at:Date.now(), data:catalog });
    anchor.removeAttribute('aria-busy');
    value.textContent = copilotLabel(settings, key, catalog);
    if (!anchor.isConnected || graph !== project() || document.activeElement !== anchor) return;
  }
  const choices = [...copilotChoices(key, catalog)];
  if (settings[key] && !choices.some(option => option.id === settings[key])) {
    choices.push({ id:settings[key], name:copilotLabel(settings, key, catalog) });
  }
  const items = choices.map(option => ({
    icon:key === 'permissions' ? 'settings' : 'chat-agent', label:option.name, selected:settings[key] === option.id,
    action:() => {
      if (settings[key] === option.id) return;
      rememberUndo(graph, captureFields(node, ['copilotSettings']));
      node.copilotSettings = { ...settings, [key]:option.id };
      if (key === 'model') node.copilotSettings.effort = '';
      persist();
      renderCanvas();
      nodeChip(node.id)?.closest('.node')?.querySelector(`[data-copilot-setting="${key}"]`)?.focus({ preventScroll:true });
    }
  }));
  if (catalog?.needsSignIn && ['model','effort'].includes(key)) {
    items.push({ icon:'copilot', label:'Sign in to GitHub', selected:false, action:() => openCliSetup('GitHub Copilot') });
  }
  openMenu(items, 0, 0, anchor);
}

async function showOpenCodePicker(anchor, node, agent, key) {
  if (anchor.getAttribute('aria-busy') === 'true') return;
  const graph = project();
  const settings = openCodeSettings(node, agent);
  if (!settings) return;
  const field = anchor.querySelector('.agent-picker-value');
  anchor.setAttribute('aria-busy', 'true');
  field.textContent = 'Loading…';
  const root = graphOwner(graph);
  let catalog = openCodeCatalogs.get(graph);
  try {
    if (!catalog || Date.now() - catalog.fetchedAt > 30000) {
      const result = await window.desktop?.openCodeCatalog?.({ projectId:root.id, graphId:graph.id, folder:root.folder });
      if (result) {
        catalog = { ...result, fetchedAt:Date.now() };
        openCodeCatalogs.set(graph, catalog);
      }
    }
  } catch { /* Show the default selection when the local catalog is unavailable. */ }
  anchor.removeAttribute('aria-busy');
  field.textContent = openCodeLabel(settings, catalog, key);
  if (!anchor.isConnected || graph !== project() || document.activeElement !== anchor) return;
  const options = [{ id:'', name:'Default' }, ...openCodeChoices(settings, catalog, key)];
  if (settings[key] && !options.some(option => option.id === settings[key])) options.push({ id:settings[key], name:settings[key] });
  openMenu(options.map(option => ({
    icon:key === 'agent' ? 'agent-in' : 'chat-agent', label:option.name, selected:settings[key] === option.id,
    action:() => {
      if (settings[key] === option.id) return;
      rememberUndo(graph, captureFields(node, ['openCodeSettings']));
      node.openCodeSettings = { ...settings, [key]:option.id };
      if (key === 'model') node.openCodeSettings.variant = '';
      persist();
      renderCanvas();
      nodeChip(node.id)?.closest('.node')?.querySelector(`[data-opencode-setting="${key}"]`)?.focus({ preventScroll:true });
    }
  })), 0, 0, anchor);
}

function agentIterations(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 1;
}

function modelEfforts(model) {
  const efforts = (model ? codexModels.find(item => item.id === model) : codexModels[0])?.efforts || [];
  return ['', ...efforts.filter(effort => effort !== 'max' || !efforts.includes('ultra'))];
}

function reasoningControl(slider) {
  const effort = slider.dataset.codexEfforts.split(',')[Number(slider.value)];
  const label = reasoningLabels[effort] || reasoningLabels[''];
  slider.parentElement.querySelector('output').textContent = label;
  slider.setAttribute('aria-valuetext', label);
  slider.style.setProperty('--slider-fill', `${Number(slider.value) / Math.max(1, Number(slider.max)) * 100}%`);
  return effort;
}

function agentCard(node) {
  const agent = state.agents.find(item => item.id === node.agentId);
  const disabled = activeAgentRuns.has(node) ? ' disabled' : '';
  const count = agentIterations(node.iterations);
  const draft = claudeDraft(agent);
  const body = `<div class="node-card agent-card" data-drag-node="${esc(node.id)}">
    ${providerIcon(agent, 'agent-badge')}
    <button type="button" class="agent-picker" data-agent-choice title="${esc(agent?.name || 'Choose an agent')}" aria-haspopup="menu" aria-expanded="false"${disabled}>
      ${pickerValue(agent?.name || 'Choose an agent')}
    </button>
    <button type="button" class="agent-run" data-run-node="${esc(node.id)}"${disabled || (!agent || draft ? ' disabled' : '')}><span>${draft ? 'Draft' : 'Run'}</span>${draft ? '' : icon('send')}</button>
  </div>`;
  const iterations = `<div class="agent-setting agent-iterations">
    <span class="agent-setting-label">Iterations</span>
    <div class="iteration-stepper">
      <button type="button" data-iteration-step="-1" aria-label="Decrease iterations"${disabled || (count === 1 ? ' disabled' : '')}>${icon('minus')}</button>
      <input type="number" min="1" max="${Number.MAX_SAFE_INTEGER}" step="1" value="${count}" aria-label="Iterations" data-agent-iterations${disabled}>
      <button type="button" data-iteration-step="1" aria-label="Increase iterations"${disabled || (count === Number.MAX_SAFE_INTEGER ? ' disabled' : '')}>${icon('plus')}</button>
    </div>
  </div>`;
  const openCode = openCodeSettings(node, agent);
  if (openCode) {
    const catalog = openCodeCatalogs.get(project());
    const setting = (key, label) => `<button type="button" class="agent-setting agent-model agent-picker"
      data-opencode-setting="${key}" aria-haspopup="menu" aria-expanded="false"${disabled}>
      <span class="agent-setting-label">${label}</span>${pickerValue(openCodeLabel(openCode, catalog, key))}
    </button>`;
    return `${body}<div class="agent-settings">
      ${setting('model', 'Model')}${setting('agent', 'Mode')}
      ${openCode.variant || openCodeChoices(openCode, catalog, 'variant').length ? setting('variant', 'Variant') : ''}${iterations}
    </div>`;
  }
  const copilot = copilotSettings(node, agent);
  if (copilot) {
    const catalog = copilotCatalogs.get(copilot.model)?.data;
    const fields = Object.entries(copilotLabels).map(([key, label]) =>
      `<button type="button" class="agent-setting agent-model agent-picker" data-copilot-setting="${key}"
        aria-haspopup="menu" aria-expanded="false"${disabled}><span class="agent-setting-label">${label}</span>
        ${pickerValue(copilotLabel(copilot, key, catalog))}</button>`).join('');
    return `${body}<div class="agent-settings">${fields}${iterations}</div>`;
  }
  const server = serverSettings(node, agent);
  if (server) {
    const provider = agent.provider;
    const catalog = serverCatalogs.get(provider)?.items;
    const fields = Object.entries(serverSetups.get(provider).fields).map(([key,label]) =>
      providerSetting('data-server-setting', key, label, serverLabel(key, server, catalog), disabled)).join('');
    return `${body}<div class="agent-settings">${fields}${iterations}</div>`;
  }
  const stream = streamSettings(node, agent);
  if (stream) {
    const provider = agent.provider;
    const catalog = streamCatalogs.get(provider)?.data;
    const fields = Object.entries(streamFields.get(provider)).map(([key,label]) => providerSetting('data-stream-setting', key, label,
      streamLabel(provider, key, stream, catalog), disabled)).join('');
    return `${body}<div class="agent-settings">${fields}${iterations}</div>`;
  }
  if (draft) {
    const fields = Object.entries(claudeLabels).map(([key,label]) => providerSetting('data-claude-setting', key, label,
      claudeChoices[key].find(([id]) => id === (node.claudeSettings?.[key] || ''))?.[1] || 'Default', disabled)).join('');
    return `${body}<div class="agent-settings">${fields}${iterations}</div>`;
  }
  const settings = codexSettings(node, agent);
  if (!settings) return agent ? `${body}<div class="agent-settings">${iterations}</div>` : body;
  const efforts = modelEfforts(settings.model);
  if (Object.hasOwn(reasoningLabels, settings.effort) && !efforts.includes(settings.effort)) {
    const legacyMaximum = settings.effort === 'max' && efforts.includes('ultra');
    efforts.splice(legacyMaximum ? efforts.indexOf('ultra') : efforts.length, 0, settings.effort);
  }
  const index = Math.max(0, efforts.indexOf(settings.effort));
  const effort = reasoningLabels[efforts[index]];
  return `${body}<div class="agent-settings">
    <button type="button" class="agent-setting agent-model agent-picker" data-codex-model aria-haspopup="menu" aria-expanded="false"${disabled}>
      <span class="agent-setting-label">Model</span>${pickerValue(modelLabel(settings.model))}
    </button>
    <div class="agent-setting agent-reasoning">
      <div><span class="agent-setting-label">Reasoning</span><output>${esc(effort)}</output></div>
      <input type="range" class="control-slider" min="0" max="${efforts.length - 1}" step="1" value="${index}" data-codex-efforts="${esc(efforts.join(','))}"
        style="--slider-fill:${index / Math.max(1, efforts.length - 1) * 100}%" aria-label="Reasoning effort"
        aria-valuetext="${esc(effort)}"${disabled || (efforts.length < 2 ? ' disabled' : '')}>
    </div>
    <button type="button" class="agent-setting agent-model agent-picker" data-codex-approval aria-haspopup="menu" aria-expanded="false"${disabled}>
      <span class="agent-setting-label">Permissions</span>${pickerValue(approvalModes[settings.approvalMode])}
    </button>
    ${settings.approvalMode === 'custom' ? `<button type="button" class="agent-setting agent-edit-permissions" data-edit-permissions${disabled}>
      <span>Edit permissions</span>${icon('settings')}
    </button>` : ''}
    ${iterations}
  </div>`;
}

function changeAgentSetting(control, value = control.value) {
  const inInspector = control.id === 'inspectAgent';
  const graph = project();
  const node = inInspector ? currentNode() : graph.nodes.find(item => item.id === control.closest('.node')?.dataset.node);
  if (!node || node.type !== 'agent' || activeAgentRuns.has(node)) return;
  if (inInspector || control.hasAttribute('data-agent-choice')) {
    const agent = state.agents.find(item => item.id === value);
    if (!agent || node.agentId === value) return;
    rememberUndo(graph, captureFields(node, ['agentId']));
    node.agentId = value;
    persist();
    renderCanvas();
    const inspector = $('#inspectAgent');
    if (inspector && node === currentNode()) {
      showInspector();
      if (inInspector) $('#inspectAgent')?.focus({ preventScroll:true });
    }
    if (!inInspector) nodeChip(node.id)?.closest('.node').querySelector('[data-agent-choice]').focus({ preventScroll: true });
    return;
  }
  if (control.hasAttribute('data-agent-iterations')) {
    const count = agentIterations(control.valueAsNumber);
    control.value = String(count);
    const stepper = control.parentElement;
    stepper.querySelector('[data-iteration-step="-1"]').disabled = count === 1;
    stepper.querySelector('[data-iteration-step="1"]').disabled = count === Number.MAX_SAFE_INTEGER;
    if (stepper.contains(document.activeElement) && document.activeElement.disabled) control.focus({ preventScroll:true });
    if (count === agentIterations(node.iterations)) return;
    rememberUndo(graph, captureFields(node, ['iterations']));
    node.iterations = count;
    persist();
    return;
  }
  const settings = codexSettings(node, state.agents.find(item => item.id === node.agentId));
  if (!settings) return;
  const next = { ...settings };
  const isModel = control.hasAttribute('data-codex-model');
  const isApproval = control.hasAttribute('data-codex-approval');
  if (isModel) {
    next.model = value;
    if (!modelEfforts(next.model).includes(settings.effort)) next.effort = '';
  } else if (isApproval) next.approvalMode = value;
  else next.effort = reasoningControl(control);
  if (Object.keys(next).every(key => next[key] === settings[key])) return;
  rememberUndo(graph, captureFields(node, ['codexSettings']));
  node.codexSettings = next;
  persist();
  if (isModel || isApproval) {
    renderCanvas();
    nodeChip(node.id)?.closest('.node').querySelector(isModel ? '[data-codex-model]' : '[data-codex-approval]').focus({ preventScroll: true });
  }
}

function openPermissionsEditor(control) {
  const graph = project();
  const node = graph.nodes.find(item => item.id === control.closest('.node')?.dataset.node);
  const settings = node && codexSettings(node, state.agents.find(item => item.id === node.agentId));
  if (settings?.approvalMode !== 'custom' || activeAgentRuns.has(node)) return;
  const fields = permissionChoices.map(({ key, label, options }) =>
    `<fieldset class="permission-field"><legend>${esc(label)}</legend><div class="permission-options">${Object.entries(options).map(([value, text]) =>
      `<label><input type="radio" name="${esc(key)}" value="${esc(value)}"
        ${value === settings.customPermissions[key] ? 'checked' : ''}><span>${esc(text)}</span></label>`).join('')}</div></fieldset>`).join('');
  modal(`<div class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-header"><h2 id="modalTitle">Custom permissions</h2><button type="button" class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div>
    <form id="permissionsForm">${fields}<div class="modal-actions">
      <button type="button" class="secondary-button" data-close-modal autofocus>Cancel</button>
      <button type="submit" class="header-button primary">Save</button>
    </div></form>
  </div>`);
  $('#permissionsForm').addEventListener('submit', event => {
    event.preventDefault();
    if (!graph.nodes.includes(node) || activeAgentRuns.has(node)) return;
    const values = new FormData(event.currentTarget);
    rememberUndo(graph, captureFields(node, ['codexSettings']));
    node.codexSettings = { ...settings, customPermissions:Object.fromEntries(permissionChoices.map(({ key }) => [key, values.get(key)])) };
    persist();
    closeModal();
    renderCanvas();
    nodeChip(node.id)?.closest('.node').querySelector('[data-edit-permissions]')?.focus({ preventScroll:true });
  });
}

function artifactCard(node, artifact, item = null) {
  const grab = `data-drag-node="${esc(node.id)}"`;
  if (artifact.kind === 'image') {
    return `<div class="node-card image-card" ${grab}><img src="${esc(artifact.image)}"
      alt="${esc(artifact.name || 'Image')}" draggable="false"></div>`;
  }
  if (artifact.kind === 'text') {
    if (item !== null) return feedTextCard(node, artifact, item);
    if (artifact.editable) return `<textarea class="node-card text-result list-text-editor" data-result-text="${item ?? ''}"
      aria-label="${item === null ? 'Node text' : `Text ${item + 1}`}" spellcheck="false">${esc(artifact.text)}</textarea>`;
    return `<div class="node-card text-result" ${grab}>${esc(artifact.text)}</div>`;
  }
  if (artifact.kind === 'list') return resultGrid(node, []);
  if (artifact.kind === 'audio' || artifact.kind === 'video') return mediaCard(node, artifact, item);
  const actions = artifact.kind === 'project'
    ? '<button type="button" class="secondary-button" data-artifact-action="open">Open</button>'
    : `<button type="button" class="icon-button" data-artifact-action="save" title="Save a copy" aria-label="Save a copy">${icon('download')}</button>`;
  return `<div class="node-card artifact-card" ${grab}>
    <span class="artifact-name" title="${esc(artifact.name)}">${esc(artifact.name)}</span><div class="artifact-actions">${actions}</div>
  </div>`;
}

function elapsedTime(startedAt) {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function pendingResult(node, grab) {
  if (node.status === 'running') {
    const stopping = resultRequests.get(node)?.stopping;
    return `<div class="node-card result-preview result-working" ${grab}>
      <div class="result-working-copy">
        <span class="result-stage" data-result-stage>${esc(stopping ? 'Stopping…' : node.progress || 'Working…')}</span>
        <span class="result-elapsed" data-elapsed-since="${node.startedAt}">${elapsedTime(node.startedAt)}</span>
      </div>
      <button type="button" class="result-stop" data-stop-result="${esc(node.id)}" aria-label="Stop" title="Stop" ${stopping ? 'disabled' : ''}>${icon('stop')}</button>
    </div>`;
  }
  if (['failed', 'stopped', 'interrupted'].includes(node.status)) {
    return `<div class="node-card result-preview result-notice" ${grab}>${esc(node.error || activityLabels[node.status])}</div>`;
  }
  return `<div class="node-card result-preview" ${grab}>${icon('file-preview')}</div>`;
}

function resultGrid(node, items) {
  const active = selectedList === node ? node.activeResult : null;
  const feed = isFeedList(items);
  const tiles = items.map((artifact, index) => {
    const label = `${nodeLabels[artifact.kind] || 'Item'} ${index + 1}`;
    const selected = index === active;
    const slot = `${node.results?.length || node.images?.length > 1 ? 'result' : 'list'}:${index}`;
    const content = artifact.kind === 'image'
      ? `<button type="button" class="result-image-tile" aria-label="Select ${esc(label)}" aria-pressed="${selected}">
          <img src="${esc(artifact.image)}" alt="${esc(artifact.name || label)}" draggable="false"></button>`
      : artifactCard(node, artifact, index);
    return `<div class="result-entry${isVisualMedia(artifact) ? ' visual-result' : ''}${selected ? ' selected-result' : ''}" data-result-item="${index}">
        <div class="result-tile" data-result-choice="${index}">${content}<div class="result-item-actions">
          <button type="button" class="icon-button feed-remove" data-list-remove="${index}" aria-label="Remove item ${index + 1}" title="Remove item">${icon('close')}</button>
          ${window.desktop?.revealNodeFile ? `<button type="button" class="icon-button" data-reveal-node-file="${slot}"
            aria-label="Show ${esc(label)} in folder" title="Show in folder">${icon('folder-outline')}</button>` : ''}
        </div></div>
        <button type="button" class="icon-button node-connect result-connect" data-connect-from="${esc(node.id)}" data-connect-item="${index}"
          aria-label="Connect ${esc(label)}" title="Drag to connect ${esc(label)}">${icon('connect-arrow')}</button></div>`;
  });
  const rows = [];
  const columns = feed ? 1 : 3;
  for (let start = 0; start < tiles.length; start += columns) rows.push(tiles.slice(start, start + columns).join(''));
  return `<div class="node-card result-grid${feed ? ' feed-grid' : ''}${items.some(isVisualMedia) ? ' visual-grid' : ''}" style="--result-columns:${Math.max(1, Math.min(columns, items.length))}" data-drag-node="${esc(node.id)}">
    ${rows.map(row => `<div class="result-row">${row}</div>`).join('')}${!tiles.length
      ? '<div class="feed-empty">Paste text or drop an audio node</div>' : ''}</div>`;
}

function nodeMarkup(node, numbers) {
  if (node.type === 'comment') {
    const selected = selectedNodes.has(node.id);
    const direction = commentDirection(node.pointerAngle);
    return `<article class="node comment${selected ? ' selected' : ''}" data-node="${esc(node.id)}" data-comment-direction="${direction}" style="left:${node.x}px;top:${node.y}px">
      <div class="node-header" data-drag-node="${esc(node.id)}">
        <input type="text" class="comment-text" data-node-body="${esc(node.id)}" aria-label="Comment text" placeholder="Comment…" value="${esc(node.body)}" spellcheck="false" readonly>
        <button type="button" class="comment-pointer" data-chip-node="${esc(node.id)}" aria-label="Comment pointer" aria-pressed="${selected}" title="Drag to aim">${icon('comment-pointer')}</button>
      </div></article>`;
  }
  if (node.type === 'note') {
    const selected = selectedNodes.has(node.id);
    const resized = Number.isFinite(node.width) && Number.isFinite(node.height);
    const sizing = resized ? `width:${node.width}px;--card-height:${node.height}px;` : '';
    const showHint = !node.body && !node.noteHintDismissed;
    return `<article class="node note${selected ? ' selected' : ''}${resized ? ' resized' : ''}" data-node="${esc(node.id)}"
      style="left:${node.x}px;top:${node.y}px;${sizing}">
      <div class="node-card note-paper" data-drag-node="${esc(node.id)}">
        <textarea class="note-body" data-node-body="${esc(node.id)}" rows="3" aria-label="Note text" ${showHint ? 'data-note-hint' : ''}>${showHint ? 'Write a note…' : esc(node.body)}</textarea>
        <button type="button" class="note-fold" data-chip-node="${esc(node.id)}" aria-label="Select note" aria-pressed="${selected}"></button>
      </div>${resizeFrameMarkup}</article>`;
  }
  const usesList = node.type === 'list' || node.type === 'result';
  const artifact = usesList ? resultArtifact(node) : normalizeArtifact(node.artifact);
  const items = usesList ? resultItems(node) : [];
  const title = nodeTitle(node, artifact, numbers.get(node.id));
  const showResultProgress = node.type === 'result' && node.status === 'running' && Boolean(artifact);
  const inputPort = { agent: 'data', result: 'input', subspace: 'data', output: 'output' }[node.type];
  const connecting = pointerMode?.type === 'connect' && pointerMode.from === node.id;
  const fileSlot = nodeFileSlot(node, artifact);
  const subspaceFolder = node.type === 'subspace' && node.space?.id && window.desktop?.openGraphFolder;
  const folderLabel = subspaceFolder ? 'Open subspace folder' : 'Show in folder';
  const folderAction = subspaceFolder ? `data-open-subspace-folder="${esc(node.space.id)}"`
    : fileSlot && window.desktop?.revealNodeFile ? `data-reveal-node-file="${esc(fileSlot)}"` : '';
  const header = `<div class="node-header" data-drag-node="${esc(node.id)}">
    ${folderAction ? `<button type="button" class="node-file-button" ${folderAction}
      title="${folderLabel}" aria-label="${folderLabel}">${icon('folder-outline')}</button>` : ''}
    <button type="button" class="node-chip wire-${outputKind(node) || 'result'}" data-chip-node="${esc(node.id)}"
      ${inputPort ? `data-input-port="${inputPort}"` : ''} aria-pressed="${selectedNodes.has(node.id)}">
      <span class="node-heading-icon">${icon(nodeIcon[artifact?.kind || node.type])}</span><span class="node-title">${esc(title)}</span>
    </button>
    ${outputKind(node) ? `<button type="button" class="icon-button node-connect${connecting ? ' connecting' : ''}"
      data-connect-from="${esc(node.id)}" aria-label="Connect output" title="Drag to connect"><span class="node-connect-visual">${icon('connect-arrow')}</span></button>` : ''}
    ${node.type === 'reference' || isVisualMedia(artifact) ? '<span class="node-resolution" hidden></span>' : ''}
  </div>`;
  let body = '';
  if (node.type === 'prompt') {
    body = `<textarea class="node-card prompt-text" data-node-body="${esc(node.id)}" aria-label="Node text" placeholder="Text…">${esc(node.body)}</textarea>`;
  }
  if (node.type === 'list') body = `${resultGrid(node, items)}<button type="button" class="secondary-button list-add"
    data-list-add>${icon('plus')}<span>Add text</span></button>`;
  if (node.type === 'subspace') {
    body = `<div class="node-card agent-card subspace-card" data-drag-node="${esc(node.id)}">
      <button type="button" class="secondary-button" data-open-subspace="${esc(node.id)}">Open</button>
      <button type="button" class="agent-run" data-run-node="${esc(node.id)}" ${activeAgentRuns.has(node) ? 'disabled' : ''}><span>Run</span>${icon('send')}</button></div>`;
  }
  if (node.type === 'reference') {
    body = isImageSource(node.image)
      ? artifactCard(node, { kind: 'image', image: node.image, name: node.imageName })
      : `<div class="node-card image-card legacy-image-picker" data-drag-node="${esc(node.id)}">
        <button class="icon-button" data-upload-image="${esc(node.id)}" aria-label="Choose an image">${icon('image')}</button>
      </div>`;
  }
  if (node.type === 'agent') body = agentCard(node);
  if (node.type === 'result') {
    const grab = `data-drag-node="${esc(node.id)}"`;
    body = artifact ? (artifact.kind === 'list' ? resultGrid(node, items) : artifactCard(node, artifact)) : pendingResult(node, grab);
    if (showResultProgress) {
      body = `<div class="result-footer result-progress">${pendingResult(node, grab)}</div>${body}`;
    } else if (artifact && ['failed', 'stopped', 'interrupted'].includes(node.status)) {
      body += `<div class="result-footer">${pendingResult(node, grab)}</div>`;
    }
  }
  if (['file', 'project', 'audio', 'video'].includes(node.type) && artifact) {
    body = artifactCard(node, artifact);
  }
  const visualList = items.some(isVisualMedia);
  const resized = !visualList && Number.isFinite(node.width) && Number.isFinite(node.height);
  const gridWidth = isFeedList(items) ? (items.some(item => item.kind === 'audio') ? AUDIO_CARD_WIDTH : 360)
    : (node.resultGridWidth ?? node.imageGridWidth ?? 660);
  const sizing = resized ? `width:${node.width}px;--card-height:${node.height}px;`
    : items.length && !visualList && Number.isFinite(gridWidth) ? `width:${gridWidth}px;` : '';
  const typedClass = node.type === 'result' ? (artifact ? `result-${artifact.kind}` : `result-${node.status || 'idle'}`) : '';
  const runningClass = activeAgentRuns.has(node) ? 'agent-working' : '';
  return `<article class="node ${node.type} ${typedClass} ${runningClass} ${resized ? 'resized' : ''} ${visualList ? 'visual-list' : ''} ${showResultProgress ? 'has-result-progress' : ''} ${selectedNodes.has(node.id) ? 'selected' : ''}"
    data-node="${esc(node.id)}" style="left:${node.x}px;top:${node.y}px;${sizing}">${header}${body}${body && !visualList ? resizeFrameMarkup : ''}</article>`;
}

const feedWidths = new WeakMap();
const collisionSizes = new Map();
const pendingCollisions = new Set();
const separationAnimations = new Map();
const reducedCanvasMotion = matchMedia('(prefers-reduced-motion: reduce)');
let collisionGraph;
let collisionTimer;
let separationFrame;

function collisionBounds(article) {
  const bounds = nodeBounds(article);
  const heading = article.querySelector(':scope > .node-header > :is(.node-chip, .comment-text)');
  if (article.classList.contains('visual-list')) {
    const widths = [...article.querySelectorAll(':scope > .visual-grid > .result-row')].map(row => {
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      return [...row.children].reduce((width, entry, index) => {
        const style = getComputedStyle(entry);
        return width + entry.offsetWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd) + (index ? gap : 0);
      }, 0);
    });
    // List actions widen rows on hover. Only the cards themselves take up canvas space.
    bounds.width = Math.max(heading?.offsetWidth || 0, ...widths);
  } else if (heading) {
    const bodyWidths = [...article.querySelectorAll(':scope > :is(.node-card, .list-add, .result-footer)')].map(card => card.offsetWidth);
    bounds.width = Math.max(heading.offsetWidth, ...bodyWidths);
  }
  return bounds;
}

function recordCollisionSize(article) {
  if (article.matches('.comment, .note')) return false;
  const { id, width, height } = collisionBounds(article);
  const previous = collisionSizes.get(id);
  if (previous && Math.abs(previous.width - width) <= 1 && Math.abs(previous.height - height) <= 1) return false;
  collisionSizes.set(id, { width, height });
  pendingCollisions.add(id);
  return true;
}

function scheduleCollisionCheck() {
  clearTimeout(collisionTimer);
  if (!pendingCollisions.size || pointerMode) return;
  collisionTimer = setTimeout(() => {
    if (pointerMode || collisionGraph !== project()) return;
    const changed = [...pendingCollisions];
    pendingCollisions.clear();
    const displaced = resolveCanvasOverlaps(changed);
    if (!displaced.length) return;
    rememberGeometry(collisionGraph, displaced);
    persist();
  }, 140);
}

function renderSeparationFrame() {
  separationFrame = null;
  for (const [article, animation] of separationAnimations) {
    if (!article.isConnected || animation.playState !== 'running') separationAnimations.delete(article);
  }
  renderEdges();
  if (separationAnimations.size) separationFrame = requestAnimationFrame(renderSeparationFrame);
}

function resolveCanvasOverlaps(changed, group = []) {
  if (!changed.length) return [];
  const articles = [...dom.nodes.children].filter(article => !article.matches('.comment, .note'));
  const boxes = articles.map(collisionBounds).filter(box => box.width > 0 && box.height > 0);
  const positions = separateNodes(boxes, changed, group);
  if (!positions.size) return [];
  const graph = project();
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const before = captureGeometry([...positions.keys()].map(id => nodes.get(id)));
  const surface = dom.surface.getBoundingClientRect();
  const { zoom } = graph.view;
  const moves = articles.filter(article => positions.has(article.dataset.node)).map(article => {
    const bounds = article.getBoundingClientRect();
    return { article, x: (bounds.left - surface.left) / zoom, y: (bounds.top - surface.top) / zoom };
  });
  for (const { article, x, y } of moves) {
    const id = article.dataset.node;
    const destination = positions.get(id);
    Object.assign(nodes.get(id), destination);
    separationAnimations.get(article)?.cancel();
    separationAnimations.delete(article);
    article.style.left = `${destination.x}px`;
    article.style.top = `${destination.y}px`;
    if (!reducedCanvasMotion.matches) {
      const animation = article.animate([
        { transform:`translate(${x - destination.x}px, ${y - destination.y}px)` },
        { transform:'none' }
      ], { duration:580, easing:'cubic-bezier(.28,.13,.25,1)' });
      separationAnimations.set(article, animation);
    }
  }
  if (separationAnimations.size && !separationFrame) separationFrame = requestAnimationFrame(renderSeparationFrame);
  else if (!separationAnimations.size) renderEdges();
  return before;
}

const nodeSizeObserver = new ResizeObserver(entries => {
  const progressing = new Set();
  let changed = false;
  for (const { target, borderBoxSize } of entries) {
    const result = target.closest('.visual-list.has-result-progress');
    if (result) progressing.add(result);
    if (target.classList.contains('node')) {
      if (target.classList.contains('comment')) positionCommentPointer(target);
      if (recordCollisionSize(target)) changed = true;
      continue;
    }
    if (target.classList.contains('node-chip')) {
      if (recordCollisionSize(target.closest('.node'))) changed = true;
      continue;
    }
    if (!target.classList.contains('result-entry')) continue;
    const toggle = target.querySelector('[data-feed-toggle]');
    if (!toggle) continue;
    const width = borderBoxSize[0].inlineSize;
    if (feedWidths.get(toggle) === width) continue;
    feedWidths.set(toggle, width);
    syncFeedToggle(toggle);
  }
  progressing.forEach(fitResultProgress);
  if (changed) scheduleCollisionCheck();
  renderEdges();
});

function fitResultProgress(article) {
  const grid = article.querySelector(':scope > .visual-grid');
  const progress = article.querySelector(':scope > .result-progress');
  const tiles = grid.querySelectorAll('.visual-result > .result-tile');
  let left = Infinity, right = -Infinity;
  for (const tile of tiles) {
    const bounds = tile.getBoundingClientRect();
    left = Math.min(left, bounds.left);
    right = Math.max(right, bounds.right);
  }
  if (right <= left) return;
  const { zoom } = project().view;
  const offset = (left - grid.getBoundingClientRect().left) / zoom;
  progress.style.marginInlineStart = `${offset}px`;
  progress.style.width = `${(right - left) / zoom}px`;
}

function commentDirection(angle) {
  const index = Number.isFinite(angle) ? Math.round(angle / COMMENT_POINTER_STEP) : 4;
  return ((index % 8) + 8) % 8;
}

function commentPointerSlots(width, height) {
  const middle = height / 2;
  const corner = (middle + COMMENT_POINTER_DISTANCE) * Math.SQRT1_2;
  const leftCorner = middle - corner;
  const rightCorner = width - middle + corner;
  return [
    [width + COMMENT_POINTER_DISTANCE, middle], [rightCorner, middle + corner],
    [width / 2, height + COMMENT_POINTER_DISTANCE], [leftCorner, middle + corner],
    [-COMMENT_POINTER_DISTANCE, middle], [leftCorner, middle - corner],
    [width / 2, -COMMENT_POINTER_DISTANCE], [rightCorner, middle - corner]
  ];
}

function positionCommentPointer(article) {
  const field = article.querySelector('.comment-text');
  const pointer = article.querySelector('.comment-pointer');
  const direction = Number(article.dataset.commentDirection);
  const [x, y] = commentPointerSlots(field.offsetWidth, field.offsetHeight)[direction];
  const angle = (direction - COMMENT_POINTER_DEFAULT) * 45;
  const prior = parseFloat(pointer.style.rotate);
  const turn = Number.isFinite(prior) ? angle + 360 * Math.round((prior - angle) / 360) : angle;
  pointer.style.left = `${x}px`;
  pointer.style.top = `${y}px`;
  pointer.style.rotate = `${turn}deg`;
}

function aimCommentPointer(event, mode, margin) {
  const field = mode.article.querySelector('.comment-text');
  const bounds = field.getBoundingClientRect();
  const zoom = mode.graph.view.zoom;
  const x = (event.clientX - bounds.left) / zoom;
  const y = (event.clientY - bounds.top) / zoom;
  const current = Number(mode.article.dataset.commentDirection);
  const distances = commentPointerSlots(field.offsetWidth, field.offsetHeight).map(([left, top]) => Math.hypot(x - left, y - top));
  const closest = distances.indexOf(Math.min(...distances));
  if (closest === current || distances[closest] + margin >= distances[current]) return;
  const octant = closest > 4 ? closest - 8 : closest;
  mode.node.pointerAngle = octant * COMMENT_POINTER_STEP;
  mode.article.dataset.commentDirection = String(closest);
  mode.pointer.classList.add('aiming');
  positionCommentPointer(mode.article);
}

function resizePrompt(textarea) {
  if (textarea.closest('.resized')) return;
  textarea.style.height = '0px';
  textarea.style.height = `${textarea.scrollHeight + 3}px`;
}

function resizeFeedText(textarea) {
  textarea.style.height = '0px';
  textarea.style.height = `${Math.min(320, Math.max(96, textarea.scrollHeight + 3))}px`;
}

function fittedImageWidth(image, border = 2) {
  if (!image.naturalHeight) return IMAGE_CARD_WIDTH;
  const ratio = image.naturalWidth / image.naturalHeight;
  return Math.max(1 + border, Math.min(IMAGE_CARD_WIDTH, (IMAGE_CARD_HEIGHT - border) * ratio + border));
}

function sizeResultPreview(entry, ratio) {
  entry.style.setProperty('--tile-ratio', ratio);
  entry.classList.toggle('portrait-result', ratio < 1);
}

function showMediaResolution(node, width, height) {
  const label = node.querySelector(':scope > .node-header > .node-resolution');
  if (!label || !width || !height) return;
  label.textContent = `${width} × ${height}`;
  label.hidden = false;
}

function renderCanvas({ keepCollisionPositions = false } = {}) {
  if (contextMenuAnchor) closeMenu();
  nodeSizeObserver.disconnect();
  const previousMedia = new Map([...dom.nodes.querySelectorAll('[data-media-path]')].map(card =>
    [card.dataset.mediaKey, card]));
  const graph = project();
  if (collisionGraph !== graph || keepCollisionPositions) {
    collisionGraph = graph;
    collisionSizes.clear();
    pendingCollisions.clear();
    clearTimeout(collisionTimer);
  }
  const numbers = agentNumbers(graph);
  dom.nodes.innerHTML = graph.nodes.map(node => nodeMarkup(node, numbers)).join('');
  syncMediaCards(dom.nodes, previousMedia, (card, video) => {
    if (!video.videoHeight) return;
    const article = card.closest('.node');
    const ratio = video.videoWidth / video.videoHeight;
    card.style.setProperty('--video-aspect', ratio);
    const entry = card.closest('.visual-result');
    if (entry) sizeResultPreview(entry, ratio);
    else {
      showMediaResolution(article, video.videoWidth, video.videoHeight);
      if (!article.classList.contains('resized')) article.style.width = `${Math.min(VIDEO_CARD_WIDTH, VIDEO_CARD_HEIGHT * ratio)}px`;
    }
  });
  dom.nodes.querySelectorAll('.prompt-text').forEach(resizePrompt);
  dom.nodes.querySelectorAll('.feed-text-content:not([hidden]) textarea').forEach(resizeFeedText);
  for (const img of dom.nodes.querySelectorAll('.node > .image-card img')) {
    const node = img.closest('.node');
    const fit = () => {
      if (!img.naturalHeight) return;
      showMediaResolution(node, img.naturalWidth, img.naturalHeight);
      if (node.classList.contains('resized')) return;
      const frame = img.parentElement;
      const border = frame.offsetWidth - frame.clientWidth;
      node.style.width = `${fittedImageWidth(img, border)}px`;
    };
    if (img.complete) fit();
    else img.addEventListener('load', fit, { once: true });
  }
  for (const img of dom.nodes.querySelectorAll('.visual-result img')) {
    const fit = () => { if (img.naturalHeight) sizeResultPreview(img.closest('.visual-result'), img.naturalWidth / img.naturalHeight); };
    if (img.complete) fit();
    else img.addEventListener('load', fit, { once:true });
  }
  if (keepCollisionPositions) {
    for (const article of dom.nodes.children) recordCollisionSize(article);
    pendingCollisions.clear();
  }
  dom.nodes.querySelectorAll('.node, .node-chip, .result-entry').forEach(el => nodeSizeObserver.observe(el, { box:'border-box' }));
  applyView();
}

function defaultChatAgent() {
  return state.agents.find(agent => agent.provider === 'Codex') || builtInChatAgent;
}

function chatNodeAgent(node, graph, numbers = agentNumbers(graph)) {
  return { key:`node:${node.id}`, label:nodeTitle(node, null, numbers.get(node.id)), node,
    agent:state.agents.find(agent => agent.id === node.agentId) };
}

function chatAgentChoices(graph) {
  const fallback = defaultChatAgent();
  const agents = state.agents.includes(fallback) ? state.agents : [fallback, ...state.agents];
  const numbers = agentNumbers(graph);
  return [
    ...agents.map(agent => ({ key:`agent:${agent.id}`, label:agent.name, agent })),
    ...graph.nodes.filter(node => node.type === 'agent').map(node => chatNodeAgent(node, graph, numbers))
  ];
}

function selectedChatAgent(graph) {
  const key = chatAgentFilters.get(graph);
  return key ? chatAgentChoices(graph).find(item => item.key === key) : undefined;
}

function isChatMessageFor(message, key, defaultKey) {
  if (message.chatAgentKey) return message.chatAgentKey === key;
  return key === defaultKey && ['user', 'agent'].includes(message.role);
}

function showChatAgentPicker(anchor) {
  if (contextMenuAnchor === anchor) { closeMenu(true); return; }
  const graph = project();
  const selected = selectedChatAgent(graph)?.key;
  const options = [{ key:undefined, label:'All Agents' }, ...chatAgentChoices(graph)];
  openMenu(options.map(option => ({
    icon:option.node || !option.agent ? 'chat-agent' : providerGlyph(option.agent), label:option.label,
    selected:option.key === selected,
    action:() => {
      if (option.key) chatAgentFilters.set(graph, option.key);
      else chatAgentFilters.delete(graph);
      renderChat(true);
    }
  })), 0, 0, anchor);
}

function chatActivityBody(message) {
  const steps = (message.steps || []).map(step => `<li class="activity-comment">${esc(step.text)}</li>`).join('');
  const stage = liveChatStages.get(message) || '';
  const running = message.status === 'running';
  const outcome = running || message.status === 'complete' ? message.text : message.text || activityLabels[message.status];
  return `${steps ? `<ul class="activity-steps">${steps}</ul>` : ''}
    ${running ? `<div class="activity-live" ${stage ? '' : 'hidden'}>${esc(stage)}</div>` : ''}
    ${outcome ? `<div class="activity-status">${esc(outcome)}</div>` : ''}`;
}

function chatFollowsBottom() {
  return dom.chat.scrollHeight - dom.chat.clientHeight - dom.chat.scrollTop < 36;
}

function renderChat(forceFollow = false) {
  const graph = project();
  const target = selectedChatAgent(graph);
  const label = target?.label || 'All Agents';
  $('#chatAgentLabel').textContent = label;
  $('#chatAgentPicker').title = label;
  $('#chatInput').setAttribute('aria-label', target ? `Message to ${label}` : 'Message to project');
  const previousScroll = dom.chat.scrollTop;
  const follow = forceFollow || chatFollowsBottom();
  const defaultKey = `agent:${defaultChatAgent().id}`;
  const messages = target ? graph.messages.filter(message => isChatMessageFor(message, target.key, defaultKey)) : graph.messages;
  dom.chat.innerHTML = messages.map(m => `<div data-chat-message="${esc(m.id)}" class="message${m.role === 'activity' ? ' message-activity' : m.role === 'user' ? ' message-user' : ''}">
    <div class="message-meta">
      <span class="message-avatar ${m.role === 'user' ? '' : 'agent'}">${m.role === 'user' ? 'Y' : icon('chat-agent')}</span>
      <span class="message-name">${esc(m.role === 'user' ? 'You' : m.agentName || (m.role === 'progress' ? 'Progress' : 'Agent'))}</span>
      <span class="message-time">${esc(formatTime(m.createdAt))}</span>
    </div>
    <div class="message-body">${m.role === 'activity' ? chatActivityBody(m) : esc(m.text)}</div>
    ${(m.attachments || []).map(a => `<span class="message-attachment">${icon('chat-file')}${esc(a.name)}</span>`).join('')}
  </div>`).join('');
  dom.chat.scrollTop = follow ? dom.chat.scrollHeight : previousScroll;
}

function startChatActivity(p, target) {
  const entry = { id:uid('run'), role:'activity', agentName:target.label, chatAgentKey:target.key,
    status:'running', steps:[], createdAt:new Date().toISOString() };
  const activeTools = new Map();
  let stageId;
  function showStage(text, id) {
    stageId = id;
    if (liveChatStages.get(entry) === text) return;
    liveChatStages.set(entry, text);
    if (p !== project()) return;
    const line = dom.chat.querySelector(`[data-chat-message="${CSS.escape(entry.id)}"] .activity-live`);
    if (!line) return;
    const follow = chatFollowsBottom();
    line.textContent = text;
    line.hidden = !text;
    if (follow) dom.chat.scrollTop = dom.chat.scrollHeight;
  }
  function showActiveTool() {
    const [id, text] = [...activeTools].at(-1) || [];
    showStage(text || '', id);
  }
  showStage(activityLabels.running);
  p.messages.push(entry);
  const refresh = () => {
    if (!containsGraph(p)) return;
    if (p === project()) renderChat();
    persist();
  };
  refresh();
  return {
    id:entry.id,
    report(update) {
      if (entry.status !== 'running') return;
      if (update?.kind === 'status-end') {
        activeTools.delete(update.stageId);
        if (stageId === update.stageId) showActiveTool();
        return;
      }
      const text = typeof update?.text === 'string' ? update.text.trim().slice(0, 1200) : '';
      if (!text) return;
      if (update.kind === 'status') {
        if (update.stageId) activeTools.set(update.stageId, text);
        showStage(text, update.stageId);
        return;
      }
      if (update.kind !== 'message') return;
      showActiveTool();
      if (entry.steps.at(-1)?.text === text) return;
      entry.steps.push({ kind:'message', text });
      refresh();
    },
    finish(status, text = '') {
      liveChatStages.delete(entry);
      entry.status = status;
      entry.text = text;
      if (status === 'complete' && !text && !entry.steps.length) {
        const index = p.messages.indexOf(entry);
        if (index !== -1) p.messages.splice(index, 1);
      }
      refresh();
    }
  };
}

function formatTime(value) { try { return new Intl.DateTimeFormat('en-GB', { hour:'2-digit', minute:'2-digit' }).format(new Date(value)); } catch { return ''; } }
function renderAll() {
  renderSidebar();
  renderCanvas();
  renderChat(true);
  renderWindowStatus();
  dom.stage.querySelector('.inspector-mini')?.remove();
}

function applyView() {
  if (contextMenuAnchor && contextMenuAnchor.id !== 'chatAgentPicker') closeMenu();
  const v = project().view;
  dom.surface.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
  dom.stage.style.setProperty('--canvas-zoom', v.zoom);
  dotGrid.setView(v);
  $('#zoomLabel').textContent = `${Math.round(v.zoom * 100)}%`;
  renderAlignmentGuides(pointerMode?.type === 'node' ? pointerMode.alignment : null, v);
  renderEdges();
}

function renderAlignmentGuides(alignment, view) {
  for (const [axis, id] of [['x', '#alignmentGuideX'], ['y', '#alignmentGuideY']]) {
    const guide = $(id);
    const match = alignment?.[axis];
    guide.hidden = !match?.locked;
    if (!guide.hidden) guide.style[axis === 'x' ? 'left' : 'top'] = `${Math.round(match.value * view.zoom + view[axis])}px`;
  }
}

function worldPoint(clientX, clientY) {
  const r = dom.stage.getBoundingClientRect(), v = project().view;
  return { x: (clientX - r.left - v.x) / v.zoom, y: (clientY - r.top - v.y) / v.zoom };
}
function stagePoint(clientX, clientY) { const r = dom.stage.getBoundingClientRect(); return { x: clientX - r.left, y: clientY - r.top }; }
function nodeChip(nodeId) {
  return dom.nodes.querySelector(`[data-chip-node="${CSS.escape(nodeId)}"]`);
}

function refreshAgentNumbers(graph) {
  for (const [id, ordinal] of agentNumbers(graph)) {
    const title = nodeChip(id)?.querySelector('.node-title');
    if (title) title.textContent = `${nodeLabels.agent} ${ordinal}`;
  }
  if (graph === project() && chatAgentFilters.has(graph)) renderChat();
}

function resultEntry(nodeId, item) {
  return nodeChip(nodeId)?.closest('.node')?.querySelector(`[data-result-item="${item}"]`);
}

function updateResultSelection(node, index) {
  if (index === null) {
    delete node.activeResult;
    delete node.activeImage;
  } else node.activeResult = index;
  const article = nodeChip(node.id)?.closest('.node');
  for (const entry of article?.querySelectorAll('.result-entry[data-result-item]') || []) {
    const selected = Number(entry.dataset.resultItem) === index;
    entry.classList.toggle('selected-result', selected);
    entry.querySelector('.result-image-tile')?.setAttribute('aria-pressed', String(selected));
  }
}

function clearListSelection() {
  if (!selectedList) return false;
  updateResultSelection(selectedList, null);
  selectedList = null;
  return true;
}

function selectListItem(node, index) {
  if (!resultItems(node)[index]) return;
  if (node !== selectedList) clearListSelection();
  setSelected([]);
  selectedList = node;
  updateResultSelection(node, index);
  renderEdges();
}

function outputHandle(nodeId, item) {
  return item === null ? nodeChip(nodeId)?.parentElement.querySelector('.node-connect')
    : resultEntry(nodeId, item)?.querySelector('.result-connect');
}

function portWorld(nodeId, inputPort = null, item = null) {
  const chip = nodeChip(nodeId);
  if (!chip) return null;
  const bounds = chip.getBoundingClientRect();
  const y = bounds.top + bounds.height / 2;
  if (inputPort !== null) return chip.dataset.inputPort === inputPort ? worldPoint(bounds.left, y) : null;
  const arrow = outputHandle(nodeId, item);
  if (!arrow) return null;
  if (item !== null) {
    const entry = resultEntry(nodeId, item);
    const tile = entry.querySelector('.result-tile').getBoundingClientRect();
    const centerY = tile.top + tile.height / 2;
    const leadX = worldPoint(tile.right, centerY).x;
    const arrowRight = arrow.getBoundingClientRect().right;
    return getComputedStyle(arrow).visibility === 'visible' && arrowRight > tile.right
      ? { ...worldPoint(arrowRight, centerY), leadX }
      : worldPoint(tile.right, centerY);
  }
  return { ...worldPoint(arrow.getBoundingClientRect().right, y), leadX: worldPoint(bounds.right, y).x };
}

function curve(a, b) {
  const start = a.leadX === undefined ? `M ${a.x} ${a.y}` : `M ${a.leadX} ${a.y} H ${a.x}`;
  if (Math.abs(a.y - b.y) < .02) return `${start} H ${b.x}`;
  const bend = Math.max(30, Math.min(280, Math.abs(b.x - a.x) * .48));
  return `${start} C ${a.x + bend} ${a.y}, ${b.x - bend} ${b.y}, ${b.x} ${b.y}`;
}

function renderEdges() {
  const p = project();
  const nodes = new Map(p.nodes.map(node => [node.id, node]));
  const paths = p.edges.flatMap(edge => {
    const a = portWorld(edge.from, null, edge.fromItem ?? null);
    const b = portWorld(edge.to, edge.toPort);
    if (!a || !b) return [];
    const active = selectedNodes.has(edge.from) || selectedNodes.has(edge.to)
      || (selectedList?.id === edge.from && selectedList.activeResult != null && selectedList.activeResult === edge.fromItem);
    const source = nodes.get(edge.from);
    const flowing = activeAgentRuns.has(source) || activeAgentRuns.has(nodes.get(edge.to));
    const wire = edge.toPort === 'data'
      ? (edge.fromItem == null ? outputKind(source) : resultArtifact(source, edge.fromItem)?.kind) || 'result'
      : wireByPort[edge.toPort];
    const path = curve(a, b);
    return `<g class="wire-${wire}"><path class="edge-path ${active ? 'active' : ''}" d="${path}"/>
      ${flowing ? `<path class="edge-flow" pathLength="100" d="${path}"/>` : ''}
      <path class="edge-hit" d="${path}" data-edge-id="${esc(edge.id)}"/></g>`;
  });
  dom.edges.style.setProperty('--flow-delay', `-${Math.round(performance.now()) % 1800}ms`);
  dom.edges.innerHTML = paths.join('');
  refreshEdgeCursor();
}

function setZoom(next, clientX, clientY) {
  const v = project().view, r = dom.stage.getBoundingClientRect();
  const px = (clientX ?? (r.left + r.width / 2)) - r.left, py = (clientY ?? (r.top + r.height / 2)) - r.top;
  const wx = (px - v.x) / v.zoom, wy = (py - v.y) / v.zoom;
  v.zoom = Math.max(.25, Math.min(2, next)); v.x = px - wx * v.zoom; v.y = py - wy * v.zoom;
  applyView(); persist();
}

function onCanvasWheel(event) {
  if (event.target.closest('.inspector-mini')) return;
  const text = event.target.closest('.feed-text-full, .feed-text-content textarea');
  if (!event.ctrlKey && !event.metaKey && text?.scrollHeight > text?.clientHeight) return;
  event.preventDefault();
  const { deltaMode, deltaY, deltaX } = event;
  if (event.ctrlKey) {
    if (deltaY) setZoom(project().view.zoom * (deltaY < 0 ? 1.08 : 1 / 1.08), event.clientX, event.clientY);
    return;
  }
  const horizontalOnly = event.shiftKey && !deltaX;
  const unitX = deltaMode === 1 ? 16 : deltaMode === 2 ? dom.stage.clientWidth : 1;
  const unitY = deltaMode === 1 ? 16 : deltaMode === 2 ? dom.stage.clientHeight : 1;
  const view = project().view;
  view.x -= (horizontalOnly ? deltaY : deltaX) * unitX;
  if (!horizontalOnly) view.y -= deltaY * unitY;
  applyView();
  persist();
}

function fitView() {
  const p = project();
  if (!p.nodes.length) {
    p.view = { x: 0, y: 0, zoom: 1 };
  } else {
    const cards = [...dom.nodes.children];
    const minX = Math.min(...cards.map(el => el.offsetLeft - 40));
    const minY = Math.min(...cards.map(el => el.offsetTop));
    const maxX = Math.max(...cards.map(el => el.offsetLeft + Math.max(el.offsetWidth, el.querySelector('.node-header')?.scrollWidth || 0) + 40));
    const maxY = Math.max(...cards.map(el => el.offsetTop + el.offsetHeight));
    const { clientWidth: width, clientHeight: height } = dom.stage;
    const zoom = Math.min(1, Math.max(.25, Math.min((width - 52) / (maxX - minX), (height - 70) / (maxY - minY))));
    p.view = { zoom, x: (width - (maxX - minX) * zoom) / 2 - minX * zoom, y: (height - (maxY - minY) * zoom) / 2 - minY * zoom };
  }
  applyView();
  persist();
}

function closeMenu(restoreFocus = false) {
  const anchor = contextMenuAnchor;
  contextMenu?.remove();
  contextMenu = null;
  contextMenuAnchor = null;
  if (!anchor) return;
  anchor.setAttribute('aria-expanded', 'false');
  anchor.removeAttribute('aria-controls');
  if (restoreFocus && anchor.isConnected) anchor.focus({ preventScroll:true });
}

function openMenu(items, clientX, clientY, anchor = null) {
  closeMenu();
  if (!items.length) return;
  const formLabel = anchor?.dataset.formChoice;
  const menu = document.createElement('div'); menu.className = 'node-menu';
  if (anchor) {
    menu.classList.add('agent-choice-menu');
    menu.id = 'agentChoiceMenu';
    menu.setAttribute('role', 'menu');
    const openCodeMenu = { model:'OpenCode models', agent:'OpenCode modes', variant:'OpenCode variants' }[anchor.dataset.opencodeSetting];
    const copilotMenu = copilotLabels[anchor.dataset.copilotSetting];
    const providerMenu = anchor.matches('[data-server-setting], [data-stream-setting], [data-claude-setting]') ? anchor.querySelector('.agent-setting-label')?.textContent : '';
    menu.setAttribute('aria-label', formLabel || openCodeMenu || (copilotMenu ? `Copilot ${copilotMenu.toLowerCase()}` : '') || providerMenu || (anchor.hasAttribute('data-codex-model') ? 'Models'
      : anchor.hasAttribute('data-codex-approval') ? 'Permission modes' : 'Agents'));
    if (anchor.closest('.node.agent')) {
      menu.classList.add('canvas-agent-menu');
      menu.style.setProperty('--menu-zoom', project().view.zoom);
    }
  }
  menu.innerHTML = items.map((item, i) => item.divider ? '<div class="menu-divider"></div>'
    : `<button type="button" class="menu-item ${item.danger ? 'danger' : ''}" data-menu-index="${i}"
      ${anchor ? `role="menuitemradio" aria-checked="${item.selected}" tabindex="-1"` : ''}><span class="menu-glyph">${icon(item.icon)}</span><span class="menu-label">${esc(item.label)}</span>${anchor && item.selected ? `<span class="menu-tick">${icon('check')}</span>` : ''}</button>`).join('');
  (anchor?.closest('.modal') || document.body).append(menu);
  let selectedButton;
  if (anchor) {
    const row = anchor.hasAttribute('data-agent-choice') ? anchor.closest('.agent-card') : anchor;
    const bounds = (row || anchor).getBoundingClientRect();
    const below = innerHeight - bounds.bottom - 16;
    const above = bounds.top - 16;
    const width = formLabel ? bounds.width : Math.max(220, Math.min(360, bounds.width));
    menu.style.width = `${Math.min(innerWidth - 20, width)}px`;
    const height = menu.offsetHeight;
    const flip = height > below && above > below;
    clientX = bounds.left;
    clientY = flip ? bounds.top - 6 - height : bounds.bottom + 6;
    contextMenuAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    anchor.setAttribute('aria-controls', menu.id);
    const buttons = [...menu.querySelectorAll('.menu-item')];
    selectedButton = buttons.find(button => button.getAttribute('aria-checked') === 'true') || buttons[0];
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.stopPropagation();
        if (event.key === 'Escape') event.preventDefault();
        closeMenu(true);
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        document.activeElement?.closest('[data-menu-index]')?.click();
        return;
      }
      const active = buttons.indexOf(document.activeElement);
      const indices = { ArrowDown:(active + 1) % buttons.length,
        ArrowUp:(active - 1 + buttons.length) % buttons.length, Home:0, End:buttons.length - 1 };
      const index = indices[event.key];
      if (index === undefined) return;
      event.preventDefault();
      buttons[index]?.focus();
    });
  }
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = `${Math.max(10, Math.min(clientX, innerWidth - w - 10))}px`;
  menu.style.top = `${Math.max(10, Math.min(clientY, innerHeight - h - 10))}px`;
  menu.addEventListener('click', ev => {
    const button = ev.target.closest('[data-menu-index]');
    if (!button) return;
    const action = items[Number(button.dataset.menuIndex)]?.action;
    closeMenu(Boolean(anchor));
    action?.();
  });
  contextMenu = menu;
  selectedButton?.focus();
}

function formChoice(id, label, options, value = options[0].value) {
  const current = options.find(option => option.value === value) || options[0];
  return `<label class="form-label" for="${id}" id="${id}Label">${esc(label)}</label>
    <button type="button" class="form-select form-choice" id="${id}" value="${esc(current.value)}"
      data-form-choice="${esc(label)}" aria-haspopup="menu" aria-expanded="false" aria-labelledby="${id}Label ${id}Value">
      <span id="${id}Value">${esc(current.label)}</span>${icon('chevron')}</button>`;
}

function bindFormChoice(id, options, onChange) {
  const anchor = document.getElementById(id);
  if (!anchor) return;
  const value = document.getElementById(`${id}Value`);
  const show = () => openMenu(options.map(option => ({
    ...option,
    selected:option.value === anchor.value,
    action:() => { anchor.value = option.value; value.textContent = option.label; onChange?.(option.value); }
  })), 0, 0, anchor);
  anchor.addEventListener('click', () => {
    if (contextMenuAnchor === anchor) closeMenu(true);
    else show();
  });
  anchor.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    show();
  });
}

function showAgentPicker(anchor) {
  if (anchor.disabled) return;
  if (contextMenuAnchor === anchor) { closeMenu(true); return; }
  const node = anchor.id === 'inspectAgent' ? currentNode()
    : project().nodes.find(item => item.id === anchor.closest('.node')?.dataset.node);
  if (!node || activeAgentRuns.has(node)) return;
  const registeredAgent = state.agents.find(agent => agent.id === node.agentId);
  if (anchor.dataset.streamSetting) {
    void showStreamPicker(anchor, node, registeredAgent, anchor.dataset.streamSetting);
    return;
  }
  if (anchor.dataset.serverSetting) {
    void showServerPicker(anchor, node, registeredAgent, anchor.dataset.serverSetting);
    return;
  }
  if (anchor.dataset.claudeSetting) {
    showClaudePicker(anchor, node, anchor.dataset.claudeSetting);
    return;
  }
  if (anchor.dataset.copilotSetting) {
    void showCopilotPicker(anchor, node, registeredAgent, anchor.dataset.copilotSetting);
    return;
  }
  if (anchor.dataset.opencodeSetting) {
    void showOpenCodePicker(anchor, node, registeredAgent, anchor.dataset.opencodeSetting);
    return;
  }
  const isModel = anchor.hasAttribute('data-codex-model');
  const isApproval = anchor.hasAttribute('data-codex-approval');
  const userSettings = codexSettings(node, registeredAgent);
  const current = isModel ? userSettings?.model || '' : isApproval ? userSettings?.approvalMode : node.agentId;
  const options = isApproval ? Object.entries(approvalModes).map(([id, name]) => ({ id, name })) : isModel
    ? [{ id:'', name:modelLabel('') }, ...codexModels]
    : state.agents;
  if (isModel && current && !options.some(option => option.id === current)) options.push({ id:current, name:current });
  openMenu(options.map(option => ({
    icon: isApproval ? 'settings' : isModel ? 'chat-agent' : providerGlyph(option),
    label:option.name,
    selected:option.id === current,
    action:() => changeAgentSetting(anchor, option.id)
  })), 0, 0, anchor);
}


function addNode(type, values = {}, point = null, p = project(), imageWidth = null) {
  return insertNode(p, makeCanvasNode(type, values, point, p, imageWidth));
}

function makeCanvasNode(type, values, point, p, imageWidth) {
  const bounds = dom.stage.getBoundingClientRect();
  const { x, y, zoom } = p.view;
  const center = point || { x: (bounds.width / 2 - x) / zoom, y: (bounds.height / 2 - y) / zoom };
  const widths = { prompt: 360, note: NOTE_CARD_WIDTH, reference: imageWidth || IMAGE_CARD_WIDTH, agent: AGENT_CARD_WIDTH,
    subspace: SUBSPACE_CARD_WIDTH, list: 326, audio: AUDIO_CARD_WIDTH, video: VIDEO_CARD_WIDTH };
  const width = widths[type] || 246;
  const offset = p.nodes.filter(n => Math.abs(n.x + width / 2 - center.x) < 65 && Math.abs(n.y + 45 - center.y) < 65).length * 26;
  const left = Math.max((12 - x) / zoom, center.x - width / 2 + offset);
  const top = Math.max((12 - y) / zoom, center.y - 45 + offset);
  return Object.assign(newNode(type, left, top, state.agents[0]?.id), values);
}

function addSubspace(point) {
  addNode('subspace', {}, point);
  project().subspacesCollapsed = false;
  renderProjectList();
  persist();
}

function addComment(point) {
  const bounds = dom.stage.getBoundingClientRect();
  const anchor = point || worldPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
  // The SVG tip is eight pixels down and left of its center in the starting orientation.
  const [pointerX, pointerY] = commentPointerSlots(COMMENT_HEIGHT, COMMENT_HEIGHT)[COMMENT_POINTER_DEFAULT];
  const node = newNode('comment', anchor.x - pointerX + 8, anchor.y - pointerY - 8);
  node.pointerAngle = COMMENT_POINTER_DEFAULT * COMMENT_POINTER_STEP;
  insertNode(project(), node);
  focusComment(node.id);
}

function focusComment(id) {
  nodeChip(id)?.closest('.node').querySelector('.comment-text')?.focus({ preventScroll:true });
}

function insertNode(p, node, incoming = null) {
  p.nodes.push(node);
  if (incoming) p.edges.push({ id: uid('edge'), to: node.id, ...incoming });
  rememberInsertion(p, [node]);
  persist(Boolean(node.image || node.artifact || node.space));
  if (project() === p) {
    selectNode(node.id);
    dom.stage.querySelector('.inspector-mini')?.remove();
    renderCanvas();
    dom.stage.focus({ preventScroll: true });
  }
  return node;
}

function showAddNodeMenu(anchor, point = null) {
  const bounds = anchor.getBoundingClientRect();
  openMenu([
    { icon: 'text', label: 'Text', action: () => {
      addNode('prompt', {}, point);
      dom.nodes.querySelector('.node.selected .prompt-text')?.focus({ preventScroll:true });
    } },
    { icon: 'node-image', label: 'Image…', action: () => handleReferenceUpload(null, point) },
    { icon: 'node-list', label: 'List', action: () => {
      addNode('list', {}, point);
      dom.stage.focus({ preventScroll:true });
    } },
    { icon: 'node-audio', label: 'Audio…', action: () => pickMedia('audio', point) },
    { icon: 'node-video', label: 'Video…', action: () => pickMedia('video', point) },
    { icon: 'chat-file', label: 'File…', action: () => pickLocalFile(point) },
    { icon: 'chat-agent', label: 'Agent', action: () => addNode('agent', {}, point) },
    { icon: 'node-space', label: 'Subspace', action: () => addSubspace(point) },
    { divider:true },
    { icon: 'message', label: 'Comment', action: () => addComment(point) },
    { icon: 'node-text', label: 'Note', action: () => {
      addNode('note', {}, point);
      dom.nodes.querySelector('.node.selected.note .note-body')?.focus({ preventScroll:true });
    } }
  ], bounds.left, bounds.bottom + 5);
}

function isBlankCanvas(target) {
  return dom.stage.contains(target) && !target.closest('.node, .inspector-mini, .zoom-controls, [data-edge-id]');
}

function showCanvasAddMenu(clientX, clientY) {
  const anchor = { getBoundingClientRect:() => ({ left:clientX, bottom:clientY }) };
  showAddNodeMenu(anchor, worldPoint(clientX, clientY));
}

function showAgentConnectionMenu(p, source, clientX, clientY, item = null) {
  if (!state.agents.length) {
    toast('Add an agent in the sidebar.');
    return;
  }
  const artifact = inputArtifact(source, p, item) || { kind:outputKind(source) };
  const agents = state.agents.filter(agent => !agentInputProblem(agent.provider, artifact, serverEndpoints.get(agent.provider)));
  if (!agents.length) { toast('No agent can receive this output.'); return; }
  const point = worldPoint(clientX, clientY);
  openMenu(agents.map(agent => ({
    icon: providerGlyph(agent),
    label: agent.name,
    action: () => {
      if (project() !== p || !p.nodes.includes(source)) return;
      const node = newNode('agent', point.x, point.y - NODE_CHIP_CENTER, agent.id);
      insertNode(p, node, { from: source.id, toPort: 'data', ...(item === null ? {} : { fromItem:item }) });
    }
  })), clientX, clientY);
  contextMenu.querySelector('.menu-item')?.focus({ preventScroll: true });
}

function removeNodes(ids) {
  const p = project();
  const targets = p.nodes.filter(node => ids.has(node.id) && !['input','output'].includes(node.type) && !activeAgentRuns.has(node));
  if (!targets.length) return;
  const spaces = targets.filter(node => node.space);
  if (spaces.length) {
    const label = targets.length === 1 ? spaces[0].space.name : 'Selected nodes and Subspaces';
    confirmStorageRemoval(label, spaces.map(node => `graph:${node.space.id}`), recycle => removeCanvasNodes(p, targets, !recycle));
    return;
  }
  if (window.desktop?.saveState) void saveDesktop();
  removeCanvasNodes(p, targets);
  persist();
}

function removeCanvasNodes(p, targets, undo = true) {
  const owner = graphOwner(p);
  const wasOpen = p === project();
  const removingActiveSpace = targets.some(node => node.space && [...graphTree(node.space)].some(graph => graph.id === state.activeSubspaceId));
  const removed = new Set(targets.map(node => node.id));
  const attached = edge => removed.has(edge.from) || removed.has(edge.to);
  const removedNodes = indexedItems(p.nodes, node => removed.has(node.id));
  const removedEdges = indexedItems(p.edges, attached);
  if (undo) rememberUndo(p, () => {
    restoreIndexed(p.nodes, removedNodes);
    restoreIndexed(p.edges, removedEdges);
  });
  p.nodes = p.nodes.filter(node => !removed.has(node.id));
  p.edges = p.edges.filter(edge => !attached(edge));
  if (removingActiveSpace && owner) selectProject(owner.id, owner === p ? null : p.id);
  else if (wasOpen) {
    setSelected([...selectedNodes].filter(id => !removed.has(id)));
    renderCanvas();
    if (chatAgentFilters.has(p)) renderChat();
    dom.stage.focus({ preventScroll:true });
  }
  if (targets.some(node => node.type === 'subspace')) renderProjectList();
}

function removeNode(id) { removeNodes(new Set([id])); }

function selectNode(id) {
  setSelected(id ? [id] : [], true);
}

function setSelected(ids, clearItem = ids.length > 0) {
  const cleared = clearItem && clearListSelection();
  if (selectedNodes.size === ids.length && ids.every(id => selectedNodes.has(id))) {
    if (cleared) renderEdges();
    return;
  }
  selectedNodes = new Set(ids);
  selection = ids.at(-1) || null;
  dom.stage.querySelector('.inspector-mini')?.remove();
  for (const el of dom.nodes.querySelectorAll('.node')) {
    const selected = selectedNodes.has(el.dataset.node);
    el.classList.toggle('selected', selected);
    el.querySelector('[data-chip-node]').setAttribute('aria-pressed', String(selected));
  }
  renderEdges();
}

function showInspector() {
  dom.stage.querySelector('.inspector-mini')?.remove();
  const node = currentNode(); if (!node) return;
  const agent = state.agents.find(item => item.id === node.agentId);
  const provider = agent?.provider;
  const endpoint = serverEndpoints.get(provider);
  const chooseImageMode = node.type === 'agent' && agentCanReadLocalInputs(provider, endpoint) && !imageInputAsFile(provider, endpoint);
  const card = document.createElement('div'); card.className = 'inspector-mini';
  const name = `<label class="form-label" for="inspectTitle">Name</label><input id="inspectTitle" class="form-input" value="${esc(node.space?.name || (node.type === 'agent' && !node.customTitle ? '' : node.title))}"/>`;
  const fields = node.type === 'agent'
    ? `${name}<label class="form-label" for="inspectAgent">Agent</label>
      <button type="button" id="inspectAgent" class="form-select agent-picker" aria-haspopup="menu" aria-expanded="false"
        ${activeAgentRuns.has(node) ? 'disabled' : ''}>${pickerValue(agent?.name || 'Choose an agent')}</button>
      <label class="form-label" for="inspectInstruction">Instruction</label>
      <input id="inspectInstruction" class="form-input" value="${esc(node.instruction || '')}" placeholder="What should this agent do?"/>
      ${chooseImageMode ? formChoice('inspectImageInputMode', 'Images', imageInputChoices, node.imageInputMode) : ''}`
    : name;
  card.innerHTML = `<div class="inspector-mini-head"><span>Node settings</span><button class="icon-button" data-inspector-close aria-label="Close">${icon('close')}</button></div>
    ${fields}<button class="danger-button" data-delete-node="${esc(node.id)}">Delete node</button>`;
  dom.stage.append(card);
  if (chooseImageMode) bindFormChoice('inspectImageInputMode', imageInputChoices, value => {
    if ((node.imageInputMode || 'auto') === value) return;
    rememberUndo(project(), captureFields(node, ['imageInputMode']));
    node.imageInputMode = value;
    persist();
  });
}

function inputLabel(node, graph, artifact) {
  const displayArtifact = node.type === 'result' || node.type === 'list' ? resultArtifact(node) : artifact;
  return nodeTitle(node, displayArtifact, node.type === 'agent' ? agentNumbers(graph).get(node.id) : undefined);
}

function renameNode(graph, node, text, editTarget) {
  const title = text.trim();
  if (title === node.title && Boolean(title) === Boolean(node.customTitle)) return;
  const restore = captureFields(node, ['title','customTitle']);
  const restoreSpace = node.space && captureFields(node.space, ['name']);
  rememberUndo(graph, () => { restore(); restoreSpace?.(); }, editTarget);
  node.title = title;
  node.customTitle = Boolean(title);
  if (node.space) { node.space.name = title || 'Subspace'; renderProjectList(); }
  const chip = nodeChip(node.id);
  if (chip?.querySelector('.node-title')) {
    const title = inputLabel(node, graph, inputArtifact(node, graph));
    chip.querySelector('.node-title').textContent = title;
  }
  if (node.type === 'agent' && graph === project() && chatAgentFilters.has(graph)) renderChat();
  renderEdges();
  persist();
}

function beginNodeRename(chip, point) {
  const graph = project();
  const node = graph.nodes.find(item => item.id === chip?.dataset.chipNode);
  if (node?.type === 'comment') { focusComment(node.id); return; }
  if (node?.type === 'note') { chip.closest('.note').querySelector('.note-body')?.focus({ preventScroll:true }); return; }
  const title = chip?.querySelector('.node-title');
  if (!node || !title) return;
  const range = point && document.caretRangeFromPoint(point.clientX, point.clientY);
  selectNode(node.id);
  const box = document.createElement('div');
  box.className = `${chip.className} node-renaming`;
  box.dataset.chipNode = node.id;
  if (chip.dataset.inputPort) box.dataset.inputPort = chip.dataset.inputPort;
  const field = document.createElement('input');
  field.className = 'node-name-editor';
  field.setAttribute('aria-label', 'Node name');
  field.value = title.textContent;
  const caret = range?.startContainer === title.firstChild ? range.startOffset : field.value.length;
  box.append(chip.querySelector('.node-heading-icon').cloneNode(true), field);
  chip.replaceWith(box);
  let finished = false;
  const finish = commit => {
    if (finished) return;
    finished = true;
    box.replaceWith(chip);
    if (commit && field.value !== title.textContent && containsGraph(graph) && graph.nodes.includes(node)) {
      renameNode(graph, node, field.value);
    } else renderEdges();
  };
  field.addEventListener('input', renderEdges);
  field.addEventListener('blur', () => finish(true), { once:true });
  field.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    finish(event.key === 'Enter');
    chip.focus({ preventScroll:true });
  });
  field.focus({ preventScroll:true });
  field.setSelectionRange(caret, caret);
  renderEdges();
}
function openNodeMenu(id, anchor) {
  const node = project().nodes.find(item => item.id === id);
  if (!node || ['input','output'].includes(node.type)) return;
  selectNode(id);
  const r = anchor.getBoundingClientRect();
  if (node.type === 'comment' || node.type === 'note') {
    const label = node.type;
    openMenu([
      { icon:'message', label:`Edit ${label}`, action:() => beginNodeRename(nodeChip(id)) },
      { icon:'trash', label:`Delete ${label}`, danger:true, action:() => removeNode(id) }
    ], r.left, r.bottom + 4);
    return;
  }
  openMenu([
    { icon:'settings',label:'Node settings',action:()=>{selectNode(id);showInspector();} },
    { divider:true },
    { icon:'trash',label:node.space ? 'Remove Subspace' : 'Delete node',danger:true,action:()=>removeNode(id) }
  ], r.left, r.bottom + 4);
}

function openListItemMenu(nodeId, index, anchor) {
  const graph = project();
  const node = graph.nodes.find(item => item.id === nodeId);
  const item = node && resultItems(node)[index];
  if (!item) return;
  selectListItem(node, index);
  const bounds = anchor.getBoundingClientRect();
  openMenu([{ icon:'trash', label:'Delete item', danger:true, action:() => deleteListItem(graph, node, resultItems(node).indexOf(item)) }],
    bounds.left, bounds.bottom + 4);
  contextMenu.querySelector('.menu-item').focus({ preventScroll:true });
}

function modal(content) { closeMenu(); dom.modal.innerHTML = content; dom.modal.classList.remove('hidden'); dom.modal.querySelector('[autofocus]')?.focus(); }
function closeModal() {
  closeMenu(); stopDictation(); clearInterval(voiceInterval); voiceInterval = null;
  const setup = $('#codexSetupModal');
  if (setup?.dataset.status === 'signing-in') void window.desktop.cancelCodexSignIn().catch(() => {});
  if ($('#copilotSetupModal')?.dataset.status === 'signing-in') void window.desktop.cancelCopilotSignIn().catch(() => {});
  if ((setup || $('#agentWelcomeModal, [data-back-to-agents]')) && state.codexSetup === 'pending') {
    state.codexSetup = 'later'; persist();
  }
  dom.modal.classList.add('hidden'); dom.modal.innerHTML = '';
}

function confirmStorageRemoval(label, keys, remove) {
  modal(`<div class="modal storage-removal-modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-header"><h2 id="modalTitle">Remove ${esc(label)}?</h2></div>
    <p class="modal-description">Choose whether to keep the local files. The Recycle Bin option applies to folders created by Apsis.</p>
    <div class="modal-actions remove-storage-actions">
      <button type="button" class="secondary-button" data-close-modal autofocus>Cancel</button>
      <button type="button" class="secondary-button" id="removeFromApsis">Remove from Apsis</button>
      <button type="button" class="danger-button" id="removeAndRecycle" ${window.desktop?.trashFolders ? '' : 'disabled'}>Remove and move files to Recycle Bin</button>
    </div></div>`);
  const panel = dom.modal.querySelector('.modal');
  async function apply(recycle) {
    for (const button of panel.querySelectorAll('button:not([data-close-modal])')) button.disabled = true;
    if (window.desktop?.saveState) await saveDesktop();
    if (!panel.isConnected) return;
    remove(recycle);
    closeModal();
    if (!window.desktop?.saveState) { persist(); return; }
    const saved = await saveDesktop();
    if (!recycle || !saved) return;
    try {
      const result = await window.desktop.trashFolders(keys);
      if (result.failed) toast('Some folders could not be moved to the Recycle Bin.');
    } catch { toast('The folders could not be moved to the Recycle Bin.'); }
  }
  panel.querySelector('#removeFromApsis').addEventListener('click', () => void apply(false));
  panel.querySelector('#removeAndRecycle').addEventListener('click', () => void apply(true));
}

function projectFolderKey(project) { return `${project.mainName ? 'project-root' : 'graph'}:${project.id}`; }

function removeProjects(projects) {
  const ids = new Set(projects.map(project => project.id));
  state.projects = state.projects.filter(project => !ids.has(project.id));
  if (!state.projects.length) state.projects.push(newProject('My first project'));
  if (ids.has(state.activeProjectId)) selectProject(state.projects[0].id);
  else renderAll();
}

function confirmProjectRemoval(project) {
  confirmStorageRemoval(project.name, [projectFolderKey(project)], () => removeProjects([project]));
}

function confirmFolderRemoval(row) {
  if (row.dataset.localFolder) {
    const project = state.projects.find(item => item.id === row.dataset.localProject);
    const folder = project?.localFolders?.find(item => item.id === row.dataset.localFolder);
    if (!folder) return;
    const ids = new Set([folder.id]);
    for (const child of project.localFolders) if (ids.has(child.parentId)) ids.add(child.id);
    confirmStorageRemoval(folder.name, [`project-folder:${project.id}:${folder.id}`], () => {
      project.localFolders = project.localFolders.filter(item => !ids.has(item.id));
      renderProjectList();
    });
  } else {
    const folder = state.projectFolders.find(item => item.id === row.dataset.projectFolder);
    if (!folder) return;
    const projects = state.projects.filter(item => item.folderId === folder.id);
    const label = projects.length ? `${folder.name} and its Spaces` : folder.name;
    confirmStorageRemoval(label, [`folder:${folder.id}`, ...projects.map(projectFolderKey)], () => {
      state.projectFolders = state.projectFolders.filter(item => item !== folder);
      removeProjects(projects);
    });
  }
}

function confirmSubspaceRemoval(id) {
  const graph = state.projects.flatMap(project => [...graphTree(project)])
    .find(graph => graph.nodes.some(node => node.space?.id === id));
  const node = graph?.nodes.find(node => node.space?.id === id);
  if (node) confirmStorageRemoval(node.space.name, [`graph:${id}`], recycle => removeCanvasNodes(graph, [node], !recycle));
}
function openNewProject() {
  const choose = window.desktop?.pickProjectLocation;
  modal(`<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-header"><h2 id="modalTitle">New project</h2><button class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div>
    <form id="projectForm"><label class="form-label" for="projectNameInput">Project folder name</label>
      <input autofocus required maxlength="72" id="projectNameInput" class="form-input" placeholder="e.g. Creator"/>
      <label class="form-label" for="mainCanvasName">Main canvas name</label>
      <input maxlength="72" id="mainCanvasName" class="form-input" value="Main"/>
      ${choose ? `<label class="form-label" for="projectLocation">Create in</label><div class="input-with-button">
        <input id="projectLocation" class="form-input" readonly placeholder="Choose a location"/>
        <button class="secondary-button" id="chooseProjectLocation" type="button">Browse…</button></div>` : ''}
      <p class="form-hint" id="projectPathPreview"></p>
      <div class="modal-actions"><button class="secondary-button" type="button" data-close-modal>Cancel</button>
        <button class="header-button primary" type="submit" ${choose ? 'disabled' : ''}>Create project</button></div></form></div>`);
  const form = $('#projectForm'), location = $('#projectLocation'), name = $('#projectNameInput'), main = $('#mainCanvasName');
  function preview() {
    const folders = [location?.value, name.value.trim() || 'Project', main.value.trim() || 'Main'].filter(Boolean);
    form.querySelector('#projectPathPreview').textContent = folders.join(' → ');
  }
  name.addEventListener('input', preview);
  main.addEventListener('input', preview);
  $('#chooseProjectLocation')?.addEventListener('click', async () => {
    try {
      const path = await choose();
      if (!path || !form.isConnected) return;
      location.value = path;
      form.querySelector('[type=submit]').disabled = false;
      preview();
    } catch { toast('Could not select the project location.'); }
  });
  preview();
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!name.value.trim() || (choose && !location.value)) return;
    const p = newProject(name.value, location?.value, main.value);
    state.projects.push(p);
    closeModal();
    selectProject(p.id);
  });
}

function openNewProjectFolder() {
  const project = rootProject();
  const locations = new Map([[null, project.name]]);
  for (const folder of project.localFolders || []) locations.set(folder.id, `${locations.get(folder.parentId || null)} / ${folder.name}`);
  const locationOptions = [...locations].map(([id, label]) => ({ value:id ?? 'root', label, icon:'folder-outline' }));
  locationOptions.push({ value:'sidebar', label:'Projects sidebar', icon:'sidebar' });
  const insideProject = project.mainName ? formChoice('projectFolderLocation', 'Location', locationOptions) : '';
  modal(`<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-header"><h2 id="modalTitle">New folder</h2><button class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div>
    <form id="projectFolderForm">
      <label class="form-label" for="projectFolderName">Name</label>
      <input autofocus required maxlength="80" id="projectFolderName" class="form-input" />
      ${insideProject}
      <div class="modal-actions"><button class="secondary-button" type="button" data-close-modal>Cancel</button>
        <button class="header-button primary" type="submit">Create folder</button></div>
    </form>
  </div>`);
  bindFormChoice('projectFolderLocation', locationOptions);
  $('#projectFolderForm').addEventListener('submit', event => {
    event.preventDefault();
    const input = $('#projectFolderName');
    const name = input.value.trim();
    if (!name) {
      input.value = '';
      input.reportValidity();
      return;
    }
    const folder = { id: uid('folder'), name, collapsed: false };
    const location = $('#projectFolderLocation')?.value || 'sidebar';
    if (location === 'sidebar') state.projectFolders.push(folder);
    else {
      folder.parentId = location === 'root' ? null : location;
      (project.localFolders ||= []).push(folder);
      project.rootCollapsed = false;
      const parent = project.localFolders.find(item => item.id === folder.parentId);
      if (parent) parent.collapsed = false;
    }
    persist();
    closeModal();
    renderProjectList();
    $(`[data-project-folder="${folder.id}"], [data-local-folder="${folder.id}"]`)?.focus();
  });
}

function moveProjectToFolder(p, folderId) {
  if (p.folderId === folderId) return false;
  const folder = state.projectFolders.find(item => item.id === folderId);
  if (folderId && !folder) return false;
  p.folderId = folderId;
  if (folder) folder.collapsed = false;
  return true;
}

function openProjectSettings(id) {
  const p = state.projects.find(x => x.id === id); if (!p) return;
  const groupOptions = [{ value:'', label:'Outside folders', icon:'sidebar' },
    ...state.projectFolders.map(folder => ({ value:folder.id, label:folder.name, icon:'folder-outline' }))];
  const groupField = state.projectFolders.length ? formChoice('settingsProjectFolder', 'Project folder', groupOptions, p.folderId) : '';
  const storageField = p.mainName ? `<label class="form-label" for="settingsMainName">Main canvas name</label>
    <input id="settingsMainName" class="form-input" maxlength="72" required value="${esc(p.mainName)}"/>
    <label class="form-label" for="settingsLocation">Create in</label>
    <input id="settingsLocation" class="form-input" readonly value="${esc(p.projectParent || defaultProjectLocation || 'Documents / Apsis Projects')}"/>`
    : `<label class="form-label" for="settingsFolder">Working folder</label><div class="input-with-button">
    <input id="settingsFolder" class="form-input" value="${esc(p.folder)}" placeholder="e.g. D:\\Projects\\my-project"/>
    <button class="secondary-button" id="pickFolderButton" type="button">Browse…</button></div>
    <p class="form-hint" id="folderHint">Select a folder or enter its path.</p>`;
  modal(`<div class="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="modalTitle"><div class="modal-header"><div><span class="modal-overline">PROJECT</span><h2 id="modalTitle">Project settings</h2></div><button class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div><form id="settingsForm"><label class="form-label" for="settingsName">${p.mainName ? 'Project folder name' : 'Name'}</label><input autofocus required maxlength="72" id="settingsName" class="form-input" value="${esc(p.name)}"/>${storageField}${groupField}<div class="modal-actions"><button class="danger-button" type="button" id="deleteProjectButton">Remove Space</button><button class="secondary-button" type="button" data-close-modal>Cancel</button><button class="header-button primary" type="submit">Save</button></div></form></div>`);
  bindFormChoice('settingsProjectFolder', groupOptions);
  $('#pickFolderButton')?.addEventListener('click', async () => {
    try {
      if (window.desktop?.pickFolder) {
        const path = await window.desktop.pickFolder();
        if (path) { $('#settingsFolder').value = path; $('#folderHint').textContent = 'This folder will be used for the project.'; }
      } else if (window.showDirectoryPicker) {
        const handle = await window.showDirectoryPicker({ mode:'read' });
        $('#settingsFolder').value = handle.name;
        $('#folderHint').textContent = 'Browser preview can only read the folder name. The desktop app saves the full path.';
      } else toast('Enter the folder path manually.');
    } catch (err) { if (err.name !== 'AbortError') toast('Could not select the folder.'); }
  });
  $('#settingsForm').addEventListener('submit', event => {
    event.preventDefault();
    p.name = $('#settingsName').value.trim() || p.name;
    if (p.mainName) p.mainName = $('#settingsMainName').value.trim() || p.mainName;
    else p.folder = $('#settingsFolder').value.trim();
    moveProjectToFolder(p, $('#settingsProjectFolder')?.value || null);
    persist();
    closeModal();
    renderSidebar();
  });
  $('#deleteProjectButton').addEventListener('click', () => confirmProjectRemoval(p));
}
function openAddAgent() {
  const providers = ['Codex', ...cliSetups.keys(), ...serverSetups.keys(), 'Claude Code', 'Other'].map(label => (
    { value:label, label, icon:providerGlyph({ provider:label }) }));
  modal(`<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle"><div class="modal-header"><div><span class="modal-overline">AGENTS</span><h2 id="modalTitle">Add agent</h2></div><button class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div><form id="agentForm">${formChoice('agentProvider', 'Provider', providers)}<label class="form-label" for="agentName">Agent name</label><input autofocus required maxlength="60" class="form-input" id="agentName" placeholder="e.g. Researcher"/><div class="modal-actions"><button class="secondary-button" type="button" data-close-modal>Cancel</button><button class="header-button primary" type="submit">Add</button></div></form></div>`);
  bindFormChoice('agentProvider', providers);
  $('#agentForm').addEventListener('submit', ev => {
    ev.preventDefault();
    const provider = $('#agentProvider').value;
    state.agents.push({ id:uid('agent'), name:$('#agentName').value.trim(), provider, connection:'unconfigured' });
    persist();
    closeModal();
    renderSidebar();
    renderCanvas();
    toast('Agent added.');
    const cli = cliSetups.get(provider);
    if (cli && window.desktop?.[cli.check] && (cli.guidedSignIn || !availableClis.has(provider))) openCliSetup(provider);
    if (serverSetups.has(provider) && window.desktop?.agentServerConfig && !availableServers.has(provider)) openServerSetup(provider);
  });
}

function updateServerAvailability(provider, status) {
  if (status === 'ready') {
    availableServers.add(provider);
    if (!state.agents.some(agent => agent.provider === provider)) {
      state.agents.push({ id:serverSetups.get(provider).id, name:provider, provider });
      persist();
    }
  } else availableServers.delete(provider);
  renderAgentList();
}

async function openServerSetup(provider) {
  const config = serverSetups.get(provider);
  modal(`<div id="agentServerModal" class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-header"><div class="codex-setup-heading">${providerIcon({ provider }, 'agent-icon')}<h2 id="modalTitle">${esc(provider)}</h2></div>
      <button type="button" class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div>
    <form id="agentServerForm">
      <label class="form-label" for="agentServerUrl">Server URL</label>
      <input class="form-input" id="agentServerUrl" type="url" required autocomplete="off" value="${esc(config.url)}" />
      <label class="form-label" for="agentServerToken">Access token</label>
      <input class="form-input" id="agentServerToken" type="password" autocomplete="off" />
      <p class="modal-description" data-agent-server-status role="status"></p>
      <div class="modal-actions"><button type="button" class="secondary-button" data-agent-server-guide>Server setup</button>
        <button type="submit" class="header-button primary">Connect</button></div>
    </form></div>`);
  const panel = $('#agentServerModal');
  const url = panel.querySelector('#agentServerUrl');
  const token = panel.querySelector('#agentServerToken');
  const status = panel.querySelector('[data-agent-server-status]');
  const connect = panel.querySelector('button[type="submit"]');
  panel.querySelector('[data-agent-server-guide]').addEventListener('click', () => {
    void window.desktop.openAgentServerGuide(provider).catch(() => toast(`Could not open the ${provider} guide.`));
  });
  panel.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    connect.disabled = true;
    status.textContent = `Connecting to ${provider}…`;
    const result = await window.desktop.saveAgentServer(provider, { url:url.value, token:token.value }).catch(() => 'error');
    const messages = { ready:`Connected to ${provider}.`, 'needs-token':'Check the access token and try again.',
      unavailable:`Could not reach the ${provider} API. Check the server URL and API settings.`,
      invalid:'Enter a valid HTTPS URL or a local HTTP endpoint.', 'secure-storage-unavailable':'Windows could not save the access token securely.',
      error:'Could not save the connection.' };
    if (['ready','unavailable','needs-token'].includes(result)) {
      serverEndpoints.set(provider, url.value.trim());
      serverCatalogs.delete(provider);
      updateServerAvailability(provider, result);
      token.value = '';
      token.placeholder = 'Leave blank to keep the saved token';
    }
    status.textContent = messages[result] || messages.error;
    connect.disabled = false;
  });
  const saved = await window.desktop.agentServerConfig(provider).catch(() => null);
  if (!panel.isConnected || !saved) return;
  url.value = saved.url;
  serverEndpoints.set(provider, saved.url);
  if (saved.hasToken) token.placeholder = 'Leave blank to keep the saved token';
  if (availableServers.has(provider)) status.textContent = `Connected to ${provider}.`;
}

function updateCliAvailability(provider, status) {
  if (status === 'ready') {
    availableClis.add(provider);
    if (!state.agents.some(agent => agent.provider === provider)) {
      state.agents.push({ id:cliSetups.get(provider).id, name:provider, provider });
      persist();
    }
  } else availableClis.delete(provider);
  renderAgentList();
}

function updateCliConnection(agentId, connected) {
  const agent = state.agents.find(item => item.id === agentId);
  if (!cliSetups.has(agent?.provider) || (agent.connection === 'connected') === connected) return;
  agent.connection = connected ? 'connected' : 'unconfigured';
  renderAgentList();
  persist();
}

function openCliSetup(provider, back) {
  const cli = cliSetups.get(provider);
  const guided = cli.guidedSignIn && window.desktop?.antigravityAccountStatus && window.desktop?.openAntigravitySignIn;
  modal(`<div id="${cli.modalId}" class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-header"><div class="codex-setup-heading">${providerIcon({ provider }, 'agent-icon')}<h2 id="modalTitle">${esc(provider)}</h2></div>
      <button type="button" class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div>
    <p class="modal-description" data-cli-description role="status"></p>
    ${guided ? `<ol class="cli-sign-in-steps" data-cli-steps hidden>
      <li><strong>Open Antigravity.</strong> In its terminal, select <strong>Google OAuth</strong> and press Enter.</li>
      <li><strong>Continue in your browser.</strong> Choose your Google account and copy the one-time code.</li>
      <li><strong>Return to the terminal.</strong> Paste the code and press Enter. Then return here and select <strong>Check sign-in</strong>.</li>
    </ol>` : ''}
    <div class="modal-actions" data-cli-actions></div></div>`);
  const panel = document.getElementById(cli.modalId);
  const actions = panel.querySelector('[data-cli-actions]');
  const steps = panel.querySelector('[data-cli-steps]');
  const dismiss = back ? 'data-back-to-agents' : 'data-close-modal';
  const descriptions = {
    checking:`Checking this computer for ${provider}…`,
    ready:`Apsis found ${provider}. Agent runs and chat use the model and account configured in its CLI.`,
    missing:`Install ${provider} for Windows or locate its command-line executable.`,
    unavailable:`Apsis could not start ${provider}. Check the installation or locate another CLI.`,
    'signing-in':'Finish signing in to GitHub in your browser.',
    'checking-account':'Checking whether Antigravity is signed in…',
    'sign-in':'Antigravity is installed. Sign in with your Google account to use it in Apsis.',
    'opening-sign-in':'Opening the Antigravity terminal…',
    'sign-in-open':'The Antigravity terminal is open. Follow the steps below to finish signing in.',
    'signed-in':'Antigravity is signed in. You can choose a model and run a node to check model access.',
    'region-unavailable':'Google reports that Antigravity is unavailable for this account in its current region.',
    'account-unavailable':'Apsis could not verify your Antigravity account. You can open the terminal or check again.'
  };
  function render(status, hint) {
    if (!panel.isConnected) return;
    panel.dataset.status = status;
    panel.querySelector('[data-cli-description]').textContent = hint || descriptions[status];
    if (guided && !['missing', 'unavailable', 'checking'].includes(status)) {
      const showSteps = ['sign-in', 'opening-sign-in', 'sign-in-open', 'account-unavailable'].includes(status);
      steps.hidden = !showSteps;
      const busy = ['checking-account', 'opening-sign-in'].includes(status);
      const opening = showSteps && status !== 'sign-in-open';
      const secondaryAction = opening ? 'check-account' : status === 'sign-in-open' ? 'open-sign-in' : 'guide';
      const secondaryLabel = opening ? 'Check sign-in' : status === 'sign-in-open' ? 'Open again' : 'Google help';
      actions.innerHTML = `<button type="button" class="secondary-button" ${dismiss}>${back ? 'Back' : 'Done'}</button>
        ${busy || status === 'signed-in' ? '' : `<button type="button" class="secondary-button" data-cli-action="${secondaryAction}">${secondaryLabel}</button>
        <button type="button" class="header-button primary" data-cli-action="${opening ? 'open-sign-in' : 'check-account'}">${opening ? 'Open Antigravity' : 'Check sign-in'}</button>`}`;
      if (!busy) (actions.querySelector('.primary') || actions.querySelector(`[${dismiss}]`))?.focus({ preventScroll:true });
      return;
    }
    if (steps) steps.hidden = true;
    const controls = ['checking', 'signing-in'].includes(status) ? '' : status === 'ready'
      ? `<button type="button" class="secondary-button" data-cli-action="setup">${esc(cli.setupLabel || 'Sign-in guide')}</button>`
      : `<button type="button" class="secondary-button" data-cli-action="locate">Locate CLI…</button>
        <button type="button" class="secondary-button" data-cli-action="install">Install ${esc(provider)}</button>
        <button type="button" class="secondary-button" data-cli-action="retry">Check again</button>`;
    actions.innerHTML = `${controls}<button type="button" class="header-button primary" ${dismiss}>${back ? 'Back' : status === 'signing-in' ? 'Cancel' : 'Done'}</button>`;
    actions.querySelector('.primary')?.focus({ preventScroll:true });
  }
  async function checkAccount() {
    const wasOpen = panel.dataset.status === 'sign-in-open';
    render('checking-account');
    const status = await window.desktop.antigravityAccountStatus().catch(() => 'unavailable');
    if (status === 'signed-in') streamCatalogs.delete(provider);
    if (status === 'sign-in' && wasOpen) render('sign-in-open', 'Sign-in is still pending. Finish in the terminal and then check again.');
    else render(status === 'unavailable' ? 'account-unavailable' : status);
  }
  async function finish(status) {
    if (provider === 'OpenCode') openCodeCatalogs.delete(project());
    if (provider === 'GitHub Copilot') copilotCatalogs.clear();
    streamCatalogs.delete(provider);
    updateCliAvailability(provider, status);
    if (status === 'ready' && guided) await checkAccount();
    else render(status);
  }
  async function check() {
    render('checking');
    await finish(await window.desktop[cli.check]().catch(() => 'unavailable'));
  }
  actions.addEventListener('click', async event => {
    if (back && event.target.closest('[data-back-to-agents]')) {
      if (panel.dataset.status === 'signing-in') void window.desktop.cancelCopilotSignIn().catch(() => {});
      back();
      return;
    }
    const action = event.target.closest('[data-cli-action]')?.dataset.cliAction;
    if (action === 'open-sign-in') {
      render('opening-sign-in');
      const opened = await window.desktop.openAntigravitySignIn().catch(() => false);
      if (opened) render('sign-in-open');
      else render('account-unavailable', 'Apsis could not open the Antigravity terminal. Try again.');
    }
    if (action === 'check-account') await checkAccount();
    if (action === 'guide') await window.desktop[cli.guide]('providers').catch(() => toast(`Could not open the ${provider} guide.`));
    if (action === 'retry') await check();
    if (action === 'setup' && cli.signIn) {
      render('signing-in');
      const status = await window.desktop[cli.signIn]().catch(() => 'unavailable');
      if (status === 'ready') copilotCatalogs.clear();
      render('ready', status === 'ready' ? 'GitHub Copilot is signed in.' : 'Sign-in did not complete. Try signing in again.');
    } else if (action === 'install' || action === 'setup') {
      await window.desktop[cli.guide](action === 'setup' ? 'providers' : action).catch(() => toast(`Could not open the ${provider} guide.`));
    }
    if (action === 'locate') {
      const previous = panel.dataset.status;
      render('checking');
      const result = await window.desktop[cli.locate]().catch(() => 'unavailable');
      if (result === 'invalid') render(previous, `Choose ${cli.filenames}.`);
      else if (result) await finish(result);
      else render(previous);
    }
  });
  void check();
}

function reportAgentError(error, graph) {
  if (graph !== project()) return;
  if (error.code === 'sign-in' && window.desktop?.antigravityAccountStatus && dom.modal.classList.contains('hidden')) {
    openCliSetup('Antigravity');
  } else toast(error.message);
}

const codexSetupViews = {
  checking: { text:'Checking this computer for Codex…' },
  ready: { text:'Apsis found Codex and can use the account already signed in on this computer.', primary:'Connect Codex', action:'connect' },
  'sign-in': { text:'Apsis found Codex. Sign in through your browser to connect your account.', primary:'Sign in to Codex', action:'sign-in' },
  'signing-in': { text:'Finish signing in to Codex in your browser. Apsis will connect when you return.' },
  missing: { text:'Install Codex CLI for Windows or point Apsis to your existing Codex executable.', primary:'Install Codex CLI', action:'install', locate:true, retry:true },
  unavailable: { text:'Apsis could not check the Codex connection. Try again or locate another Codex executable.', primary:'Check again', action:'retry', locate:true }
};

function connectCodex() {
  state.codexSetup = 'connected';
  codexConnected = true;
  renderAgentList();
  persist(true);
  toast('Codex connected.');
  void window.desktop.codexModels().then(models => { codexModels = models; renderCanvas(); }).catch(() => {});
}

function openCodexSetup(back) {
  modal(`<div id="codexSetupModal" class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-header"><div class="codex-setup-heading">${providerIcon(builtInChatAgent, 'agent-icon')}<h2 id="modalTitle">Connect Codex</h2></div>
      <button type="button" class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div>
    <p class="modal-description" data-codex-setup-description role="status"></p>
    <div class="modal-actions" data-codex-setup-actions></div></div>`);
  const panel = $('#codexSetupModal');
  const actions = panel.querySelector('[data-codex-setup-actions]');
  const dismiss = back ? 'data-back-to-agents' : 'data-close-modal';
  function render(status, hint) {
    if (!panel.isConnected) return;
    const view = codexSetupViews[status] || codexSetupViews.unavailable;
    panel.dataset.status = status;
    panel.querySelector('[data-codex-setup-description]').textContent = hint || view.text;
    actions.innerHTML = `<button type="button" class="secondary-button" ${dismiss}>${back ? 'Back' : 'Later'}</button>
      ${view.locate ? '<button type="button" class="secondary-button" data-codex-action="locate">Locate Codex…</button>' : ''}
      ${view.retry ? '<button type="button" class="secondary-button" data-codex-action="retry">Check again</button>' : ''}
      ${view.primary ? `<button type="button" class="header-button primary" data-codex-action="${view.action}">${view.primary}</button>` : ''}`;
    (actions.querySelector('.primary') || actions.querySelector(`[${dismiss}]`))?.focus({ preventScroll:true });
  }
  function connect() {
    connectCodex();
    if (back) back();
    else closeModal();
  }
  async function check() {
    render('checking');
    render(await window.desktop.codexConnectionStatus().catch(() => 'unavailable'));
  }
  actions.addEventListener('click', async event => {
    if (back && event.target.closest('[data-back-to-agents]')) {
      if (panel.dataset.status === 'signing-in') void window.desktop.cancelCodexSignIn().catch(() => {});
      back();
      return;
    }
    const action = event.target.closest('[data-codex-action]')?.dataset.codexAction;
    if (action === 'connect') connect();
    if (action === 'retry') await check();
    if (action === 'install') await window.desktop.openCodexInstallGuide().catch(() => toast('Could not open the Codex installation guide.'));
    if (action === 'locate') {
      const previous = panel.dataset.status;
      render('checking');
      const result = await window.desktop.locateCodex().catch(() => 'unavailable');
      if (result === 'invalid') render(previous, 'Choose a local file named codex.exe.');
      else render(result || previous);
    }
    if (action === 'sign-in') {
      render('signing-in');
      const result = await window.desktop.signInCodex().catch(() => 'unavailable');
      if (!panel.isConnected) return;
      if (result === 'ready') connect();
      else render(result, 'Sign-in did not finish. You can try again.');
    }
  });
  void check();
}

function openAgentWelcome(discovery) {
  modal(`<div id="agentWelcomeModal" class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle" data-status="checking">
    <div class="modal-header"><h2 id="modalTitle">Set up agents</h2>
      <button type="button" class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div>
    <p class="modal-description" role="status" data-welcome-description>Looking for installed agents…</p>
    <div class="agent-welcome-list" data-welcome-agents aria-label="Agents on this computer"></div>
    <div class="modal-actions"><button type="button" class="header-button primary" data-close-modal autofocus>Continue to canvas</button></div>
  </div>`);
  const panel = $('#agentWelcomeModal');
  const rows = panel.querySelector('[data-welcome-agents]');
  void discovery.then(detected => {
    if (!panel.isConnected) return;
    const installed = detected.filter(({provider, status}) => status === 'ready' || provider === 'Codex' && status === 'sign-in');
    const agents = installed.length ? installed : [detected[0]];
    panel.dataset.status = 'ready';
    panel.querySelector('[data-welcome-description]').textContent = installed.length
      ? 'Apsis found these agent tools on this computer. Choose an agent to connect or finish its setup.'
      : 'Get started by setting up Codex. You can add more agents from the sidebar.';
    const back = () => openAgentWelcome(discovery);
    function renderRows() {
      rows.innerHTML = agents.map(({provider, status}) => {
        const codex = provider === 'Codex';
        const connected = codex ? codexConnected : state.agents.some(a => a.provider === provider && a.connection === 'connected');
        const signedIn = codex && status === 'ready';
        const needsSignIn = codex && status === 'sign-in';
        const detail = connected ? 'Connected' : signedIn ? 'Signed in on this computer'
          : needsSignIn ? 'Sign-in needed' : codex ? 'Setup needed' : 'CLI detected';
        const label = signedIn ? 'Connect' : needsSignIn ? 'Sign in' : 'Set up';
        return `<div class="agent-welcome-row">
          ${providerIcon({ provider }, 'agent-icon')}
          <div class="agent-welcome-label"><strong>${esc(provider)}</strong><span>${detail}</span></div>
          <span class="agent-status${connected || signedIn ? ' connected' : ''}" aria-hidden="true"></span>
          ${codex && connected ? '' : `<button type="button" class="secondary-button" data-welcome-provider="${esc(provider)}" aria-label="${label} ${esc(provider)}">${label}</button>`}
        </div>`;
      }).join('');
    }
    renderRows();
    rows.addEventListener('click', event => {
      const button = event.target.closest('[data-welcome-provider]');
      const agent = agents.find(entry => entry.provider === button?.dataset.welcomeProvider);
      if (!agent) return;
      if (agent.provider !== 'Codex') openCliSetup(agent.provider, back);
      else if (agent.status !== 'ready') openCodexSetup(back);
      else { connectCodex(); renderRows(); panel.querySelector('[autofocus]').focus({ preventScroll:true }); }
    });
  });
}

function reserveResult(p, node) {
  const ids = new Set(p.edges.filter(edge => edge.from === node.id && edge.toPort === 'input').map(edge => edge.to));
  const existing = p.nodes.filter(item => item.type === 'result' && ids.has(item.id));
  let result = existing.filter(item => item.status !== 'running').at(-1);
  if (result && !result.resultGridWidth && resultArtifact(result) && p === project()) {
    result.resultGridWidth = result.imageGridWidth || dom.nodes.querySelector(`[data-node="${CSS.escape(result.id)}"]`)?.offsetWidth;
  }
  if (!result) {
    const y = node.y;
    const width = node.width || (node.type === 'subspace' ? SUBSPACE_CARD_WIDTH : AGENT_CARD_WIDTH);
    const x = Math.max(node.x + width + 136, ...existing.map(item => {
      const element = dom.nodes.querySelector(`[data-node="${CSS.escape(item.id)}"]`);
      return item.x + (element?.offsetWidth || item.width || 326) + 108;
    }));
    result = newNode('result', x, y);
    result.y = y;
    p.nodes.push(result);
    p.edges.push({ id:uid('edge'), from:node.id, to:result.id, toPort:'input' });
  }
  result.status = 'running';
  result.startedAt = Date.now();
  result.progress = 'Connecting to the agent…';
  delete result.error;
  return result;
}

function updateResultStage(result, label) {
  result.progress = label;
  const element = dom.nodes.querySelector(`[data-node="${CSS.escape(result.id)}"] [data-result-stage]`);
  if (element && !resultRequests.get(result)?.stopping) element.textContent = label;
}

async function stopResult(id) {
  const result = project().nodes.find(node => node.id === id);
  const request = resultRequests.get(result);
  if (!request || request.stopping) return;
  request.stopping = true;
  renderCanvas();
  if (!request.step) return;
  try { await backend.cancel(request.step); }
  catch { toast('Could not interrupt the current iteration.'); }
}

function storeRunResult(graph, output, artifact) {
  const prior = resultArtifact(output);
  const variants = resultItems(output);
  const before = variants.length ? variants : prior ? splitResult(prior) : [];
  const incoming = splitResult(artifact);
  const feed = isFeedList([...before, ...incoming]);
  const positions = feed && graph === project() ? feedPositions(output) : [];
  const combined = feed ? [...incoming, ...before] : [...before, ...incoming];
  if (combined.length > 1) {
    if (feed && variants.length) shiftListItemEdges(graph, output, 0, incoming.length);
    output.results = combined;
    delete output.artifact;
  } else {
    output.artifact = combined[0] || artifact;
  }
  delete output.images;
  delete output.activeImage;
  delete output.imageGridWidth;
  delete output.content;
  delete output.image;
  return feed && combined.length > 1 ? { positions, count:incoming.length } : null;
}

function inputsForCombination(inputs, combination) {
  const selected = [...inputs];
  for (let slot = inputs.length - 1; slot >= 0; slot--) {
    const input = inputs[slot];
    if (input.artifact?.kind !== 'list') continue;
    const items = input.artifact.items;
    const length = BigInt(items.length);
    const item = items[Number(combination % length)];
    selected[slot] = { ...input, artifact: typeof item === 'string' ? { kind:'text', text:item } : item };
    combination /= length;
  }
  return selected;
}

async function runAgentIterations(node, payload, execution, report, publish) {
  const lists = payload.inputs.filter(input => input.artifact?.kind === 'list');
  const combineInputs = lists.length > 1;
  const combinations = combineInputs ? lists.reduce((count, input) => count * BigInt(input.artifact.items.length), 1n) : 1n;
  if (combinations === 0n) throw new Error('Add at least one item to each connected list before running this agent.');
  const iterations = BigInt(agentIterations(node.iterations));
  const total = combinations * iterations;
  const items = [];
  for (let step = 0n; step < total; step++) {
    execution.check();
    const combination = step / iterations;
    const iteration = step % iterations;
    const inputs = combineInputs ? inputsForCombination(payload.inputs, combination) : payload.inputs;
    const requestId = (step === 0n && payload.requestId) || uid('step');
    const prefix = [
      combinations > 1n && `Combination ${combination + 1n} of ${combinations}`,
      iterations > 1n && `Iteration ${iteration + 1n} of ${iterations}`
    ].filter(Boolean).join(' · ');
    const reportUpdate = update => {
      if (execution.step !== requestId || execution.stopping) return;
      report(prefix && update?.kind === 'status' && update.text ? { ...update, text: `${prefix} · ${update.text}` } : update);
    };
    execution.step = requestId;
    if (prefix) report({ kind:'status', text:prefix });
    try {
      const response = await backend.runNode({ ...payload, requestId, inputs, ...(combineInputs ? { singleResult:true } : {}) }, reportUpdate);
      execution.check();
      for (const step of response?.progress || []) reportUpdate({ kind:'status', text:String(step) });
      const artifact = responseArtifact(response);
      updateCliConnection(payload.agentId, true);
      if (publish) publish(artifact, step + 1n < total);
      if (total === 1n) return artifact;
      if (!publish) items.push(...splitResult(artifact));
    } catch (error) {
      execution.check();
      if (error instanceof BackendNotConnectedError || error.code === 'region-unavailable') updateCliConnection(payload.agentId, false);
      throw error;
    } finally {
      execution.step = null;
    }
  }
  return { kind:'list', items };
}

async function runNode(nodeId, trigger) {
  const p = project();
  const node = p.nodes.find(item => item.id === nodeId);
  if (!node || activeAgentRuns.has(node)) return;
  if (node.type === 'agent' && claudeDraft(state.agents.find(agent => agent.id === node.agentId))) {
    toast('Claude Code is a draft.');
    return;
  }
  const root = graphOwner(p);
  const inputs = p.edges.filter(edge => edge.to === nodeId).map(edge => {
    const source = p.nodes.find(item => item.id === edge.from);
    if (!source) return null;
    const artifact = inputArtifact(source, p, edge.fromItem ?? null);
    return { port:edge.toPort, node:source, item:edge.fromItem ?? null, artifact, label:inputLabel(source, p, artifact) };
  }).filter(Boolean);
  if (inputs.some(input => ['result','agent','subspace','input'].includes(input.node.type) && !input.artifact)) {
    toast('Run the upstream node first.');
    return;
  }
  const issue = inputs.map(input => inputConnectionProblem(input.node, input.port, node, p, input.item)).find(Boolean);
  if (issue) {
    toast(issue);
    return;
  }
  activeAgentRuns.add(node);
  trigger.disabled = true;
  const agent = state.agents.find(item => item.id === node.agentId);
  const output = reserveResult(p, node);
  const activity = startChatActivity(p, node.type === 'subspace' ? { label:nodeTitle(node) } : chatNodeAgent(node, p));
  const execution = { step:null, stopping:false, check() {
    if (execution.stopping || !containsGraph(p)) throw new BackendCancelledError();
  } };
  resultRequests.set(output, execution);
  renderCanvas();
  const report = update => {
    activity.report(update);
    if (typeof update?.text === 'string' && output.status === 'running'
      && (update.kind === 'status' || update.text.length <= 140)) updateResultStage(output, update.text);
  };
  let feedEntrance;
  const publish = (artifact, more) => {
    feedEntrance = storeRunResult(p, output, artifact);
    if (!more) return;
    persist();
    if (p === project()) {
      renderCanvas();
      if (feedEntrance) animateFeedInsertion(output, feedEntrance.positions, feedEntrance.count);
    }
    feedEntrance = null;
  };
  try {
    await trackAgentRequest(p, async () => {
      if (window.desktop?.openGraphFolder) {
        await saveDesktop();
        for (const input of inputs) input.artifact = inputArtifact(input.node, p, input.item);
      }
      execution.check();
      if (node.type === 'subspace') publish(await runSubspace(node, root, inputs, execution, report), false);
      else await runAgentIterations(node, { requestId:activity.id, projectId:root.id, graphId:p.id, nodeId, agentId:node.agentId,
        provider:agent?.provider, folder:root.folder, instruction:node.instruction, imageInputMode:node.imageInputMode, inputs,
        codexSettings:codexSettings(node, agent), openCodeSettings:openCodeSettings(node, agent), copilotSettings:copilotSettings(node, agent),
        serverSettings:serverSettings(node, agent), streamSettings:streamSettings(node, agent) },
      execution, report, publish);
    });
    if (!containsGraph(p)) return;
    output.status = 'complete';
    const summary = p.nodes.includes(output) ? `${nodeLabels[resultArtifact(output)?.kind || 'result']} on the canvas` : '';
    activity.finish('complete', summary);
  } catch (err) {
    if (err instanceof BackendCancelledError) {
      output.status = 'stopped';
      activity.finish('stopped');
    } else {
      output.status = 'failed';
      output.error = err.message;
      activity.finish(err instanceof BackendNotConnectedError ? 'disconnected' : 'failed', err.message);
      reportAgentError(err, p);
    }
  } finally {
    delete output.startedAt;
    delete output.progress;
    resultRequests.delete(output);
    activeAgentRuns.delete(node);
    if (containsGraph(p)) persist(true);
    if (p === project()) {
      renderCanvas();
      if (feedEntrance) animateFeedInsertion(output, feedEntrance.positions, feedEntrance.count);
    }
  }
}

function responseArtifact(response) {
  const artifact = normalizeArtifact(response?.artifact)
    || (isImageSource(response?.image) ? { kind: 'image', image: response.image } : null)
    || (response?.content != null ? { kind: 'text', text: String(response.content) } : null);
  if (!artifact) throw new Error('The agent returned no result.');
  return artifact;
}

function splitResult(artifact) {
  return artifact.kind === 'list'
    ? artifact.items.map(item => typeof item === 'string' ? { kind:'text', text:item } : item)
    : [artifact];
}

async function runSubspace(node, root, inputs, execution, report) {
  const artifact = await executeSubspace(node.space, inputs.map(input => input.artifact).filter(Boolean), {
    check:execution.check,
    read: inputArtifact,
    async run(step, artifacts, graph, sources) {
      const agent = state.agents.find(item => item.id === step.agentId);
      report({ kind:'status', text:`Running ${agent?.name || 'agent'} in ${graph.name}…` });
      const activity = startChatActivity(graph, chatNodeAgent(step, graph));
      activeAgentRuns.add(step);
      if (project() === graph) renderCanvas();
      try {
        const artifact = await runAgentIterations(step, { projectId:root.id, graphId:graph.id, nodeId:step.id,
          agentId:step.agentId, provider:agent?.provider, folder:root.folder, instruction:step.instruction, imageInputMode:step.imageInputMode,
          codexSettings:codexSettings(step, agent), openCodeSettings:openCodeSettings(step, agent), copilotSettings:copilotSettings(step, agent),
          serverSettings:serverSettings(step, agent), streamSettings:streamSettings(step, agent),
          inputs:artifacts.map((artifact, index) => ({ port:'data', artifact, label:inputLabel(sources[index], graph, artifact) })) },
        execution, update => { activity.report(update); report(update); });
        activity.finish('complete');
        return artifact;
      } catch (error) {
        if (error instanceof BackendCancelledError) activity.finish('stopped');
        else activity.finish(error instanceof BackendNotConnectedError ? 'disconnected' : 'failed', error.message);
        throw error;
      } finally {
        activeAgentRuns.delete(step);
        if (project() === graph) renderCanvas();
      }
    }
  });
  execution.check();
  return artifact;
}

function inputArtifact(node, graph = project(), item = null) {
  if (!node) return null;
  if (node.type === 'result') return resultArtifact(node, item);
  if (node.type === 'prompt') return { kind: 'text', text: node.body };
  if (node.type === 'list') {
    if (item !== null) return resultArtifact(node, item);
    return { kind:'list', items:resultItems(node).filter(value => value.kind !== 'text' || value.text.trim()) };
  }
  if (node.type === 'subspace' || node.type === 'agent') {
    const edge = graph.edges.findLast(edge => edge.from === node.id && edge.toPort === 'input');
    const result = edge && graph.nodes.find(item => item.id === edge.to);
    return result ? resultArtifact(result) : null;
  }
  if (node.type === 'reference' && isImageSource(node.image)) {
    return { kind:'image', image:node.image, name:node.imageName, ...(node.imagePath ? { path:node.imagePath } : {}) };
  }
  return normalizeArtifact(node.artifact);
}

async function sendMessage() {
  const input = $('#chatInput'), text = input.value.trim(); if (!text && !pendingFiles.length) return;
  const p = project(), root = graphOwner(p);
  const fallback = defaultChatAgent();
  const defaultKey = `agent:${fallback.id}`;
  const selected = selectedChatAgent(p);
  const target = selected || { key:defaultKey, label:fallback.name, agent:fallback };
  if (claudeDraft(target.agent)) { toast('Claude Code is a draft.'); return; }
  const message = { id:uid('msg'), role:'user', chatAgentKey:target.key, text,
    attachments:pendingFiles.map(f => ({ name:f.name, size:f.size, type:f.type })), createdAt:new Date().toISOString() };
  const history = p.messages.filter(item => ['user', 'agent'].includes(item.role) && isChatMessageFor(item, target.key, defaultKey)).slice(-24)
    .map(item => ({ role:item.role, text:item.text }));
  const files = pendingFiles;
  clearAttachments(); p.messages.push(message); input.value = ''; renderChat(true);
  const activity = startChatActivity(p, target);
  try {
    const response = await trackAgentRequest(p, () => backend.sendMessage({ requestId:activity.id, projectId:root.id, graphId:p.id,
      folder:root.folder, history, message, files, nodeId:target.node?.id, agentId:target.agent?.id, provider:target.agent?.provider || '', imageInputMode:target.node?.imageInputMode,
      codexSettings:target.node ? codexSettings(target.node, target.agent) : null,
      openCodeSettings:target.node ? openCodeSettings(target.node, target.agent) : null,
      copilotSettings:target.node ? copilotSettings(target.node, target.agent) : null,
      serverSettings:target.node ? serverSettings(target.node, target.agent) : null,
      streamSettings:target.node ? streamSettings(target.node, target.agent) : null, resolveAttachments:() => resolveChatAttachments(files) }, activity.report));
    if (!containsGraph(p)) return;
    for (const step of response?.progress || []) activity.report({ kind:'status', text:String(step) });
    if (response?.text) p.messages.push({ id:uid('msg'), role:'agent', chatAgentKey:target.key,
      text:String(response.text), agentName:target.label, createdAt:new Date().toISOString() });
    if (response?.text) updateCliConnection(target.agent?.id, true);
    activity.finish('complete');
  } catch (err) {
    if (err instanceof BackendNotConnectedError || err.code === 'region-unavailable') updateCliConnection(target.agent?.id, false);
    activity.finish(err instanceof BackendNotConnectedError ? 'disconnected' : 'failed', err.message);
    reportAgentError(err, p);
  }
}

async function resolveChatAttachments(files) {
  return Promise.all(files.map(async file => {
    if (/^image\/(?:png|jpeg|webp|gif|bmp)$/.test(file.type)) {
      return { kind:'image', image:await readImage(file), name:file.name };
    }
    const path = window.desktop?.pathForFile(file);
    if (!path) throw new Error('Could not open the attachment.');
    return window.desktop.inspectPath(path);
  }));
}

function startDictation(target, onChange, onEnd) {
  stopDictation();
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Speech) { toast('Speech recognition is unavailable on this system.'); return false; }
  const recognition = new Speech(); recognition.lang = 'ru-RU'; recognition.continuous = true; recognition.interimResults = true;
  const start = target.value || '';
  recognition.onresult = ev => {
    const transcript = [...ev.results].map(result => result[0].transcript).join(' ');
    target.value = [start, transcript].filter(Boolean).join(start && transcript ? ' ' : '');
    onChange?.(target.value);
  };
  recognition.onerror = ev => { if (ev.error !== 'no-speech' && ev.error !== 'aborted') toast(ev.error === 'not-allowed' ? 'Microphone access is required.' : 'Could not recognize speech.'); };
  recognition.onend = () => { dictation = null; onEnd?.(); };
  try { recognition.start(); dictation = recognition; return true; }
  catch { toast('Could not start the microphone.'); return false; }
}
function stopDictation() { if (dictation) { const active = dictation; dictation = null; try { active.stop(); } catch {} } $('#dictationIndicator')?.classList.add('hidden'); $('#dictationButton')?.classList.remove('recording'); }
function toggleChatDictation() {
  if (dictation) { stopDictation(); return; }
  const active = startDictation($('#chatInput'), null, () => { $('#dictationIndicator').classList.add('hidden'); $('#dictationButton').classList.remove('recording'); });
  if (active) { $('#dictationIndicator').classList.remove('hidden'); $('#dictationButton').classList.add('recording'); }
}
function openVoiceMode() {
  stopDictation();
  modal(`<div class="modal voice-modal" role="dialog" aria-modal="true" aria-labelledby="voiceTitle"><div class="modal-header"><div style="text-align:left"><span class="modal-overline">VOICE MODE</span><h2 id="voiceTitle">Voice input</h2></div><button class="icon-button" data-close-modal aria-label="Close">${icon('close')}</button></div><div id="voiceOrb" class="voice-orb">${icon('mic')}</div><div class="voice-status" id="voiceStatus"><strong>Ready to record</strong></div><div class="voice-timer" id="voiceTimer">00:00</div><textarea id="voiceTranscript" class="form-input" style="height:70px;padding:10px;resize:vertical" placeholder="Transcription appears here…" aria-label="Transcription"></textarea><div class="voice-controls"><button class="secondary-button" id="voiceToggle">Start recording</button><button class="header-button primary" id="voiceToChat">Insert into chat</button></div><p class="voice-note">Dictation uses your system’s speech recognition and may require internet access.</p></div>`);
  let seconds = 0;
  const start = () => {
    const active = startDictation($('#voiceTranscript'), null, () => { $('#voiceOrb')?.classList.remove('active'); if ($('#voiceStatus')) $('#voiceStatus').textContent = 'Recording stopped'; if ($('#voiceToggle')) $('#voiceToggle').textContent = 'Resume recording'; clearInterval(voiceInterval); });
    if (!active) return;
    $('#voiceOrb').classList.add('active'); $('#voiceStatus').innerHTML = '<strong>Listening…</strong>'; $('#voiceToggle').textContent = 'Stop';
    clearInterval(voiceInterval); voiceInterval = setInterval(() => { seconds++; $('#voiceTimer').textContent = `${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`; }, 1000);
  };
  $('#voiceToggle').addEventListener('click', () => dictation ? stopDictation() : start());
  $('#voiceToChat').addEventListener('click', () => { const content = $('#voiceTranscript').value.trim(); if (!content) { toast('Record or enter a message first.'); return; } $('#chatInput').value = [$('#chatInput').value.trim(), content].filter(Boolean).join(' '); closeModal(); $('#chatInput').focus(); });
}


function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (isImageSource(reader.result)) resolve(reader.result);
      else reject(new Error('This image format is not supported.'));
    });
    reader.addEventListener('error', () => reject(new Error('Could not read the image.')));
    if (file.size > 15 * 1024 * 1024) reject(new Error('The image exceeds 15 MB.'));
    else reader.readAsDataURL(file);
  });
}

async function importImage(file, node, point, p) {
  try {
    const image = await readImage(file);
    const imagePath = window.desktop?.pathForFile(file) || undefined;
    if (!containsGraph(p)) return;
    if (!node) {
      const preview = new Image();
      preview.src = image;
      await preview.decode().catch(() => {});
      if (containsGraph(p)) addNode('reference', { image, imageName: file.name || '', imagePath }, point, p, fittedImageWidth(preview));
    } else if (p.nodes.includes(node)) {
      rememberUndo(p, captureFields(node, ['image','imageName','imagePath']));
      node.image = image;
      node.imageName = file.name || '';
      node.imagePath = imagePath;
      persist(true);
      if (p === project()) renderCanvas();
    }
  } catch (error) { toast(error.message); }
}

function handleReferenceUpload(id, point = null) {
  const p = project();
  const node = id ? p.nodes.find(n => n.id === id) : null;
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
  picker.addEventListener('change', () => {
    if (picker.files[0]) importImage(picker.files[0], node, point, p);
  }, { once: true });
  picker.click();
}

function pickLocalFile(point) {
  const p = project();
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.addEventListener('change', () => importFiles([...picker.files], point, p), { once: true });
  picker.click();
}

async function pickMedia(kind, point) {
  if (!window.desktop?.pickMedia) { toast('Open the desktop app to add media.'); return; }
  const graph = project();
  try {
    const artifact = await window.desktop.pickMedia(kind);
    if (!artifact || !containsGraph(graph)) return;
    if (artifact.kind !== kind) { toast(`Choose a supported ${kind} file.`); return; }
    addNode(kind, { artifact }, point, graph);
  } catch (error) { toast(error.message); }
}

async function readFileArtifact(file) {
  const path = window.desktop?.pathForFile(file) || undefined;
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  const imageSubtype = /^(png|jpe?g|webp|gif|bmp)$/.test(extension) ? (extension === 'jpg' ? 'jpeg' : extension) : '';
  const mime = /^image\/(?:png|jpeg|webp|gif|bmp)$/.test(file.type) ? file.type : imageSubtype ? `image/${imageSubtype}` : '';
  if (mime && file.size <= 15 * 1024 * 1024) {
    const image = await readImage(file.type === mime ? file : file.slice(0, file.size, mime));
    return { kind:'image', image, name:file.name, path };
  }
  if (path && window.desktop?.inspectPath) return window.desktop.inspectPath(path);
  if (window.desktop?.importClipboardFile) return window.desktop.importClipboardFile(file.name, new Uint8Array(await file.arrayBuffer()));
  throw new Error('Open Apsis for Windows to import this file.');
}

function placeImportedArtifacts(p, artifacts, point, destination = null) {
  if (!containsGraph(p) || !artifacts.length || (destination && !p.nodes.includes(destination))) return;
  if (destination) { addItemsToList(p, destination, artifacts); return; }
  const bounds = dom.stage.getBoundingClientRect();
  const { x, y, zoom } = p.view;
  const origin = point || { x:(bounds.width / 2 - x) / zoom, y:(bounds.height / 2 - y) / zoom };
  const nodes = artifacts.map((artifact, index) => {
    const location = { x:origin.x + 48 * index, y:origin.y + 48 * index };
    return artifact.kind === 'image'
      ? makeCanvasNode('reference', { image:artifact.image, imageName:artifact.name, imagePath:artifact.path }, location, p)
      : makeCanvasNode(artifact.kind, { artifact }, location, p);
  });
  p.nodes.push(...nodes);
  rememberInsertion(p, nodes);
  if (p === project()) { setSelected(nodes.map(node => node.id)); renderCanvas(); }
  persist(true);
}

async function importFiles(files, point, p, destination = null) {
  const results = await Promise.allSettled(files.map(readFileArtifact));
  const artifacts = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  placeImportedArtifacts(p, artifacts, point, destination);
  const failed = results.length - artifacts.length;
  if (failed) toast(`${failed === 1 ? 'One file could' : `${failed} files could`} not be imported.`);
}

async function performArtifactAction(button) {
  const id = button.closest('.node').dataset.node;
  const node = project().nodes.find(item => item.id === id);
  const entry = button.closest('[data-result-item]');
  const artifact = inputArtifact(node, project(), entry ? Number(entry.dataset.resultItem) : null);
  if (!artifact?.path || !window.desktop?.artifactAction) return;
  try {
    await window.desktop.artifactAction(button.dataset.artifactAction, artifact.path);
  } catch (error) {
    toast(error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
  }
}

async function revealNodeFile(button) {
  const graph = project();
  const node = graph.nodes.find(item => item.id === button.closest('.node')?.dataset.node);
  if (!node || !window.desktop?.revealNodeFile) return;
  const entry = button.closest('[data-result-item]');
  const index = entry ? Number(entry.dataset.resultItem) : null;
  const listItems = () => node.results?.length ? node.results : node.images?.length > 1 ? node.images : node.artifact?.items;
  const item = index === null ? null : listItems()?.[index];
  try {
    const saved = await saveDesktop();
    if (entry && (!graph.nodes.includes(node) || listItems()?.[index] !== item)) {
      toast('This list changed. Try again.');
      return;
    }
    if (saved && await window.desktop.revealNodeFile(graph.id, node.id, button.dataset.revealNodeFile)) return;
    const artifact = inputArtifact(node, graph, index);
    if (artifact?.path && artifact.kind !== 'project' && window.desktop.artifactAction) {
      if (await window.desktop.artifactAction('reveal', artifact.path)) return;
    }
  } catch { /* Report unavailable files below. */ }
  toast('Could not show this file in Explorer.');
}

async function openCanvasFolder(id) {
  if (!window.desktop?.openGraphFolder) { toast('Open the desktop app to view the canvas folder.'); return; }
  try {
    await saveDesktop();
    if (await window.desktop.openGraphFolder(id)) return;
  } catch { /* Report unavailable folders below. */ }
  toast('Could not open the canvas folder.');
}

function hasDroppedFiles(event) {
  return event.dataTransfer?.types.includes('Files');
}

function isEditable(element) {
  return element?.isContentEditable || Boolean(element?.closest?.('input:not(.comment-text[readonly]), textarea, select'));
}

function duplicateNode(source, point) {
  const copy = structuredClone(source);
  copy.id = uid('node');
  copy.x = point.x;
  copy.y = point.y;
  if (copy.space) {
    copy.space.id = copy.id;
    copy.space.messages = [];
    const oldNodes = copy.space.nodes;
    copy.space.nodes = oldNodes.map(node => duplicateNode(node, node));
    const ids = new Map(oldNodes.map((node, index) => [node.id, copy.space.nodes[index].id]));
    copy.space.edges = copy.space.edges.map(edge => ({ ...edge, id:uid('edge'), from:ids.get(edge.from), to:ids.get(edge.to) }));
  }
  if (copy.type === 'result' && !resultArtifact(copy)) {
    copy.status = 'idle';
    delete copy.error;
    delete copy.startedAt;
    delete copy.progress;
  }
  return copy;
}

function onCopy(event) {
  if (!event.clipboardData || !dom.stage.contains(document.activeElement) || isEditable(event.target)
    || window.getSelection()?.type === 'Range') return;
  const p = project();
  const nodes = p.nodes.filter(node => selectedNodes.has(node.id) && !['input','output'].includes(node.type));
  if (!nodes.length) return;
  const ids = new Set(nodes.map(node => node.id));
  const edges = p.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to));
  const token = uid('clipboard');
  clipboardNode = { token, ...structuredClone({ nodes, edges }) };
  event.clipboardData.setData(NODE_CLIPBOARD_MIME, token);
  const artifact = nodes.length === 1 ? inputArtifact(nodes[0]) : null;
  if (artifact?.kind === 'text') event.clipboardData.setData('text/plain', artifact.text);
  if (artifact?.kind === 'list' && artifact.items.every(item => typeof item === 'string' || item.kind === 'text')) {
    event.clipboardData.setData('text/plain', artifact.items.map(item => typeof item === 'string' ? item : item.text).join('\n'));
  }
  event.preventDefault();
}

function pasteTarget() {
  const point = lastCanvasPoint ? worldPoint(lastCanvasPoint.x, lastCanvasPoint.y) : null;
  const graph = project();
  const selected = graph.nodes.includes(selectedList) ? selectedList : selectedNodes.size === 1 ? currentNode() : null;
  const destination = selected?.type === 'list' || (selected?.type === 'result' && resultArtifact(selected)?.kind === 'list') ? selected : null;
  return { graph, point, destination };
}

function pasteText(context, text) {
  if (!text?.trim() || !containsGraph(context.graph)) return;
  if (context.destination && context.graph.nodes.includes(context.destination)) addTextToList(context.graph, context.destination, text);
  else if (!context.destination) addNode('prompt', { body:text }, context.point, context.graph);
}

async function pasteWindowsFiles(context, text = '', ticket = null) {
  try {
    const result = await window.desktop.clipboardFiles();
    if (ticket?.received) return;
    if (ticket && (result?.artifacts?.length || result?.failed)) ticket.completedAt = performance.now();
    if (result?.artifacts?.length) placeImportedArtifacts(context.graph, result.artifacts, context.point, context.destination);
    else if (!result?.failed) pasteText(context, text);
    if (result?.failed) toast('Some clipboard files could not be imported.');
  } catch {
    if (ticket?.received) return;
    if (text) pasteText(context, text);
    else toast('Could not read files from the clipboard.');
  }
}

function scheduleWindowsPaste(event) {
  if (event.defaultPrevented || !window.desktop?.clipboardFiles || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey ||
    (event.code !== 'KeyV' && event.key?.toLowerCase() !== 'v') || isEditable(event.target) || !dom.modal.classList.contains('hidden')) return;
  const ticket = { context:pasteTarget(), received:false };
  nativePaste = ticket;
  setTimeout(() => { if (!ticket.received) void pasteWindowsFiles(ticket.context, '', ticket); }, 0);
  setTimeout(() => { if (nativePaste === ticket) nativePaste = null; }, 5500);
}

function onPaste(event) {
  const ticket = nativePaste;
  if (ticket) { ticket.received = true; nativePaste = null; }
  if (isEditable(event.target) || !dom.modal.classList.contains('hidden')) return;
  const token = event.clipboardData?.getData(NODE_CLIPBOARD_MIME);
  const context = ticket?.context || pasteTarget();
  const { graph:p, point, destination } = context;
  const text = event.clipboardData?.getData('text/plain');
  const copy = token && clipboardNode?.token === token ? clipboardNode : null;
  const items = [...(event.clipboardData?.items || [])];
  const files = [...(event.clipboardData?.files || [])];
  if (!files.length) files.push(...items.filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean));
  const pathText = /^\s*"?[a-z]:[\\/]/i.test(text || '');
  if (ticket?.completedAt != null && performance.now() - ticket.completedAt < 120 && !copy &&
    (files.length || !text?.trim() || pathText)) { event.preventDefault(); return; }
  if (copy) {
    event.preventDefault();
    const artifacts = destination && copy.nodes.map(node => {
      const artifact = inputArtifact(node, { nodes:copy.nodes, edges:copy.edges });
      return node.type === 'prompt' ? { ...artifact, editable:true } : artifact;
    });
    if (artifacts && artifacts.every(Boolean)) {
      addItemsToList(p, destination, artifacts.flatMap(splitResult));
      return;
    }
    const bounds = dom.stage.getBoundingClientRect();
    const location = point || worldPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
    const left = Math.min(...clipboardNode.nodes.map(node => node.x));
    const top = Math.min(...clipboardNode.nodes.map(node => node.y));
    const nodes = clipboardNode.nodes.map(node => duplicateNode(node, {
      x: location.x + node.x - left, y: location.y + node.y - top
    }));
    const ids = new Map(clipboardNode.nodes.map((node, index) => [node.id, nodes[index].id]));
    p.nodes.push(...nodes);
    p.edges.push(...clipboardNode.edges.map(edge => ({ ...edge, id:uid('edge'), from:ids.get(edge.from), to:ids.get(edge.to) })));
    rememberInsertion(p, nodes);
    setSelected(nodes.map(node => node.id));
    persist();
    renderCanvas();
    if (nodes.some(node => node.type === 'subspace')) renderProjectList();
    return;
  }
  if (files.length) { event.preventDefault(); void importFiles(files, point, p, destination); return; }
  if (window.desktop?.clipboardFiles && (!text?.trim() || pathText)) {
    event.preventDefault();
    void pasteWindowsFiles(context, text);
    return;
  }
  if (text?.trim()) { event.preventDefault(); pasteText(context, text); }
}

function clearAttachments() {
  pendingFiles = [];
  $('#attachmentInput').value = '';
  $('#pendingAttachments').classList.add('hidden');
  $('#pendingAttachments').textContent = '';
}

function selectProject(id, subspaceId = null) {
  if (state.activeProjectId === id && (state.activeSubspaceId || null) === subspaceId) return;
  if (contextMenuAnchor?.id === 'chatAgentPicker') closeMenu();
  finishPointer();
  clearListSelection();
  state.activeProjectId = id;
  state.activeSubspaceId = subspaceId;
  selectedNodes = new Set();
  selection = null;
  clearAttachments();
  stopDictation();
  $('#chatInput').value = '';
  persist();
  renderAll();
  const graph = project();
  if (subspaceId && graph.fitOnOpen) {
    delete graph.fitOnOpen;
    fitView();
  }
}

function selectSubspace(id) {
  const root = state.projects.find(p => [...graphTree(p)].some(graph => graph.id === id));
  if (root) selectProject(root.id, id);
}

function feedPositions(node) {
  const grid = nodeChip(node.id)?.closest('.node')?.querySelector('.feed-grid');
  return [...(grid?.querySelectorAll('.result-entry') || [])].map(entry => entry.getBoundingClientRect());
}

function animateFeedInsertion(node, positions, count) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const grid = nodeChip(node.id)?.closest('.node')?.querySelector('.feed-grid');
  if (!grid) return;
  const zoom = project().view.zoom;
  const motion = { duration:420, easing:'cubic-bezier(.22,.66,.28,1)' };
  const animations = [...grid.querySelectorAll('.result-entry')].flatMap((entry, index) => {
    if (index < count) return [entry.animate([
      { opacity:0, transform:'translateY(-8px) scale(.975)' },
      { opacity:.22, offset:.28 },
      { opacity:1, transform:'none' }
    ], motion)];
    const previous = positions[index - count];
    if (!previous) return [];
    const offset = (previous.top - entry.getBoundingClientRect().top) / zoom;
    return Math.abs(offset) < .5 ? [] : [entry.animate([{ translate:`0px ${offset}px` }, { translate:'0px 0px' }], motion)];
  });
  const followWires = () => {
    if (!grid.isConnected) return;
    renderEdges();
    if (animations.some(animation => animation.playState === 'running')) requestAnimationFrame(followWires);
  };
  if (animations.length) requestAnimationFrame(followWires);
}

function addTextToList(graph, node, text = '', edit = false) {
  const item = { kind:'text', text, editable:true };
  if (edit) expandedFeedTexts.add(item);
  addItemsToList(graph, node, [item], edit);
}

function addItemsToList(graph, node, items, edit = false) {
  if (!containsGraph(graph) || !graph.nodes.includes(node) || !items.length) return;
  const before = graph === project() ? feedPositions(node) : [];
  const commit = captureListEdit(graph, node);
  prependListItems(graph, node, items);
  commit();
  if (edit && graph === project()) selectListItem(node, 0);
  persist(true);
  if (graph !== project()) return;
  renderCanvas();
  animateFeedInsertion(node, before, items.length);
  const field = edit ? resultEntry(node.id, 0)?.querySelector('textarea') : dom.stage;
  field?.focus({ preventScroll:true });
}

function editList(control, removeIndex) {
  const graph = project();
  const node = graph.nodes.find(item => item.id === control.closest('.node').dataset.node);
  if (!node) return;
  if (removeIndex === undefined) { addTextToList(graph, node, '', true); return; }
  deleteListItem(graph, node, removeIndex);
}

function deleteListItem(graph, node, index) {
  if (graph !== project() || !graph.nodes.includes(node) || !resultItems(node)[index]) return;
  const commit = captureListEdit(graph, node);
  removeListItem(graph, node, index);
  commit();
  persist();
  renderCanvas();
  dom.stage.focus({ preventScroll:true });
}

function syncFeedToggle(toggle) {
  if (toggle.getAttribute('aria-expanded') === 'true') return;
  const card = toggle.closest('.feed-text');
  const preview = toggle.querySelector('.feed-text-preview');
  const content = card.querySelector('[data-feed-content]');
  toggle.removeAttribute('aria-expanded');
  if (preview.scrollHeight > preview.clientHeight) {
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', content.id);
    toggle.setAttribute('aria-label', 'Expand text');
  } else {
    toggle.removeAttribute('aria-controls');
    if (content.querySelector('textarea')) toggle.setAttribute('aria-label', 'Edit text');
    else toggle.removeAttribute('aria-label');
  }
}

function toggleFeedText(toggle, artifact) {
  if (artifact?.kind !== 'text') return;
  const card = toggle.closest('.feed-text');
  const content = card.querySelector('[data-feed-content]');
  const open = content.hidden;
  syncFeedToggle(toggle);
  if (open && !toggle.hasAttribute('aria-expanded') && !artifact.editable) return;
  const zoom = project().view.zoom;
  const before = card.getBoundingClientRect().height / zoom;
  for (const animation of card.getAnimations()) if (animation.id === 'feed-text-size') animation.cancel();
  if (open) expandedFeedTexts.add(artifact);
  else expandedFeedTexts.delete(artifact);
  content.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (open) {
    toggle.setAttribute('aria-controls', content.id);
    toggle.setAttribute('aria-label', 'Collapse text');
  } else syncFeedToggle(toggle);
  const editor = content.querySelector('textarea');
  if (open && editor) resizeFeedText(editor);
  const after = card.getBoundingClientRect().height / zoom;
  if (Math.abs(before - after) > .5 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const animation = card.animate([{ height:`${before}px` }, { height:`${after}px` }],
      { duration:310, easing:'cubic-bezier(.22,.66,.29,1)', fill:'backwards' });
    animation.id = 'feed-text-size';
  }
}

function undoCanvas(event) {
  const field = document.activeElement;
  if (pointerMode || !dom.modal.classList.contains('hidden') || (!dom.stage.contains(field) && field !== document.body)) return;
  const graph = project();
  if (!applyUndo(graph)) return;
  event.preventDefault();
  const article = field.closest('.node');
  const nodeId = article?.dataset.node;
  const inspectorId = field.closest('.inspector-mini') && field.id;
  const caret = field.selectionStart;
  const existing = new Set(graph.nodes.map(node => node.id));
  setSelected([...selectedNodes].filter(id => existing.has(id)));
  persist();
  renderCanvas({ keepCollisionPositions:true });
  renderProjectList();
  let replacement;
  if (inspectorId && currentNode()) {
    showInspector();
    replacement = document.getElementById(inspectorId);
  } else if (nodeId) {
    const next = dom.nodes.querySelector(`[data-node="${CSS.escape(nodeId)}"]`);
    if (field.matches('[data-node-body]')) replacement = next?.querySelector('[data-node-body]');
    if (field.matches('[data-result-text]')) replacement = [...(next?.querySelectorAll('[data-result-text]') || [])]
      .find(input => input.dataset.resultText === field.dataset.resultText);
  }
  (replacement || dom.stage).focus({ preventScroll:true });
  if (replacement && Number.isInteger(caret)) replacement.setSelectionRange(caret, caret);
}

function captureListEdit(graph, list, geometry = []) {
  const nodes = graph.nodes;
  const edges = graph.edges;
  const restoreList = captureFields(list, resultListFields);
  return () => {
    const undoChanges = (before, after) => {
      const added = new Set(after.filter(item => !before.includes(item)));
      const removed = indexedItems(before, item => !after.includes(item));
      return items => {
        const restored = items.filter(item => !added.has(item));
        restoreIndexed(restored, removed);
        return restored;
      };
    };
    const undoNodes = undoChanges(nodes, graph.nodes);
    const undoEdges = undoChanges(edges, graph.edges);
    rememberUndo(graph, () => {
      graph.nodes = undoNodes(graph.nodes);
      graph.edges = undoEdges(graph.edges);
      restoreList();
      geometry.forEach(entry => entry.restore());
    });
  };
}

function updateListDrop(mode, element, event) {
  const graph = mode.graph;
  const drop = document.elementsFromPoint(event.clientX, event.clientY)
    .map(hit => hit.closest('.result-grid, .node > .image-card, .node > .video-card, .node > .audio-card, .node > .prompt-text, .node > .text-result'))
    .find(card => {
      if (!card || element.contains(card)) return false;
      const target = graph.nodes.find(node => node.id === card.closest('.node').dataset.node);
      if (!target || target.status === 'running') return false;
      return card.matches('.result-grid') ? acceptsListItem(target, mode.listItem)
        : standaloneListItem(target, inputArtifact)?.kind === mode.listItem.kind;
    });
  if (mode.listDrop !== drop) {
    mode.listInsertion?.close();
    mode.listInsertion = null;
    mode.listDrop?.classList.remove('list-drop-active');
    mode.listDrop = drop;
    if (drop?.matches('.visual-grid') && isVisualMedia(mode.listItem)) {
      mode.listInsertion = createListInsertion(drop, element, () => graph.view.zoom, renderEdges);
    } else drop?.classList.add('list-drop-active');
  }
  mode.listInsertion?.update(event.clientX, event.clientY);
}

function dragResultItem(event, mode, dx, dy) {
  if (!mode.moved) {
    if (Math.hypot(dx, dy) < 5) return;
    mode.moved = true;
    dom.stage.setPointerCapture(event.pointerId);
    dom.stage.classList.add('dragging-result');
    mode.entry.classList.add('result-item-dragging');
    mode.preview = document.createElement('div');
    mode.preview.className = 'result-drag-preview';
    mode.preview.setAttribute('aria-hidden', 'true');
    const artifact = mode.artifact;
    mode.preview.innerHTML = artifact.kind === 'image' ? `<img src="${esc(artifact.image)}" alt="">`
      : artifact.kind === 'text' ? `${icon('node-text')}<span>${esc(artifact.text.slice(0, 90))}</span>`
      : `${icon('node-video')}<span>${esc(artifact.name || 'Video')}</span>`;
    document.body.append(mode.preview);
  }
  Object.assign(mode.preview.style, { left:`${event.clientX + 14}px`, top:`${event.clientY + 14}px` });
  event.preventDefault();
}

function finishListDrag(event, mode) {
  const graph = mode.graph;
  if (graph !== project() || event?.type !== 'pointerup' || !mode.moved) return false;
  let target = null;
  let previousPositions = [];
  if (mode.type === 'result-item') {
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (!isBlankCanvas(hit)) return false;
    const list = graph.nodes.find(node => node.id === mode.id);
    if (!list || list.status === 'running') return false;
    const point = worldPoint(event.clientX, event.clientY);
    const restore = captureListEdit(graph, list);
    const item = extractListItem(graph, list, mode.item, { x:point.x - 30, y:point.y - NODE_CHIP_CENTER * 2 - 24 });
    if (!item) return false;
    restore();
    selectNode(item.id);
  } else {
    const listId = mode.listDrop?.closest('.node')?.dataset.node;
    const list = graph.nodes.find(node => node.id === listId);
    const source = graph.nodes.find(node => node.id === mode.id);
    if (!list || list.status === 'running' || !source || !mode.listItem) return false;
    previousPositions = feedPositions(list);
    const restore = captureListEdit(graph, list, mode.before);
    if (!appendListItem(graph, list, source, mode.listItem, standaloneListItem(list, inputArtifact), mode.listInsertion?.index)) {
      toast('This move would create a connection loop.');
      return false;
    }
    restore();
    selectNode(list.id);
    target = list;
  }
  if (target && mode.listInsertion) {
    mode.listInsertion.settle(() => {
      renderCanvas();
      return nodeChip(target.id)?.closest('.node')?.querySelector('.result-grid');
    });
  } else {
    renderCanvas();
    if (target && isFeedList(resultItems(target))) animateFeedInsertion(target, previousPositions, 1);
  }
  persist(true);
  return true;
}

const noteLineBoxes = new WeakMap();

function textareaLineBoxes(textarea, style, width) {
  const value = textarea.value;
  const cacheable = textarea.classList.contains('note-body') && document.fonts.status === 'loaded';
  const cached = cacheable && noteLineBoxes.get(textarea);
  if (cached && cached.value === value && cached.width === width && cached.font === style.font) return cached.lines;
  // A textarea's text is not in the DOM. Measure its wrapped lines in a matching hidden element.
  const mirror = document.createElement('div');
  mirror.style.cssText = `position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;box-sizing:content-box;width:${width}px`;
  for (const key of ['font', 'fontKerning', 'fontFeatureSettings', 'fontVariationSettings', 'letterSpacing', 'wordSpacing',
    'lineHeight', 'direction', 'textAlign', 'textIndent', 'textTransform', 'tabSize', 'whiteSpace', 'overflowWrap', 'wordBreak']) {
    mirror.style[key] = style[key];
  }
  const content = document.createTextNode(value);
  mirror.append(content);
  document.body.append(mirror);
  const range = document.createRange();
  const lines = [];
  try {
    for (const line of value.matchAll(/[^\n]+/g)) {
      const start = line[0].length - line[0].trimStart().length;
      const end = line[0].trimEnd().length;
      if (start >= end) continue;
      range.setStart(content, line.index + start);
      range.setEnd(content, line.index + end);
      for (const rect of range.getClientRects()) {
        if (rect.width <= 0) continue;
        const gap = Math.max(0, (parseFloat(style.lineHeight) - rect.height) / 2);
        lines.push({ left:rect.left, right:rect.right, top:rect.top-gap, bottom:rect.bottom+gap });
      }
    }
  } finally {
    mirror.remove();
  }
  if (cacheable) noteLineBoxes.set(textarea, { value, width, font:style.font, lines });
  return lines;
}

function textareaPointerHit(textarea, event, zoom) {
  const style = getComputedStyle(textarea);
  const box = textarea.getBoundingClientRect();
  const x = (event.clientX - box.left) / zoom;
  const y = (event.clientY - box.top) / zoom;
  const right = textarea.clientLeft + textarea.clientWidth;
  if (textarea.scrollHeight > textarea.clientHeight && x >= right && x < textarea.offsetWidth - parseFloat(style.borderRightWidth)) return 'scrollbar';
  if (!textarea.value.trim()) return null;
  const leftPadding = parseFloat(style.paddingLeft);
  const width = textarea.clientWidth - leftPadding - parseFloat(style.paddingRight);
  const textX = x - textarea.clientLeft - leftPadding + textarea.scrollLeft;
  const textY = y - textarea.clientTop - parseFloat(style.paddingTop) + textarea.scrollTop;
  const selectionTail = textarea.hasAttribute('data-note-hint') ? 15 / zoom : 0;
  if (textX < 0 || textX > width + selectionTail || textY < 0) return null;
  let hit = null;
  for (const line of textareaLineBoxes(textarea, style, width)) {
    if (textY < line.top || textY >= line.bottom || textX < line.left || textX > line.right + selectionTail) continue;
    if (textX <= line.right) return 'text';
    hit = 'hint-tail';
  }
  return hit;
}

function noteHintDragTarget(target, clientX, clientY) {
  const paper = target.closest('.note-paper');
  if (!paper || target.closest('.note-fold')) return null;
  const hint = paper.querySelector('[data-note-hint]');
  if (!hint) return null;
  const bounds = paper.getBoundingClientRect();
  const inSelectionArea = clientX < bounds.left + bounds.width * .65
    && clientY < bounds.top + bounds.height * 2 / 3;
  return inSelectionArea ? hint : null;
}

function listTextUsesPointer(event, zoom) {
  const target = event.target;
  if (target.closest('[data-feed-toggle][aria-expanded="true"]')) return true;
  const editor = target.closest('.feed-text-content textarea');
  if (editor) return textareaPointerHit(editor, event, zoom);
  const content = target.closest('.feed-text-full');
  if (!content) return false;
  const bounds = content.getBoundingClientRect();
  if (content.scrollHeight > content.clientHeight && event.clientX >= bounds.left + content.clientWidth * zoom) return true;
  const range = document.createRange();
  range.selectNodeContents(content);
  return [...range.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom);
}

function onStagePointerDown(event) {
  if (pointerMode || event.target.closest('.zoom-controls')) return;
  if (event.button === 2) {
    const { x, y } = project().view;
    const item = event.target.closest('[data-result-item]');
    pointerMode = { type:'pan', pointerId:event.pointerId, startX:event.clientX, startY:event.clientY, x, y,
      menuOnClick:isBlankCanvas(event.target), nodeMenuId:event.target.closest('.node')?.dataset.node,
      menuItem:item?.dataset.resultItem, moved:false };
    dom.stage.setPointerCapture(event.pointerId);
    event.preventDefault();
    return;
  }
  if (event.button !== 0) return;
  if (findEdgeHit(event.target, event.clientX, event.clientY)) return;
  if (isBlankCanvas(event.target)) {
    selectNode(null);
    pointerMode = { type:'marquee', pointerId:event.pointerId, startX:event.clientX, startY:event.clientY };
    dom.stage.setPointerCapture(event.pointerId);
    dom.stage.focus({ preventScroll:true });
    event.preventDefault();
    return;
  }
  const resizeHandle = event.target.closest('[data-resize-node]');
  if (resizeHandle) {
    const article = resizeHandle.closest('.node');
    separationAnimations.get(article)?.finish();
    const node = project().nodes.find(item => item.id === article.dataset.node);
    const direction = resizeHandle.dataset.resizeNode;
    const [, , cursor] = resizeDirections[direction];
    selectNode(node.id);
    pointerMode = {
      type: 'resize', pointerId: event.pointerId, id: node.id, graph: project(), before: captureGeometry([node]),
      startX: event.clientX, startY: event.clientY, frame: measureResize(node, article, direction), resizeHandle
    };
    resizeHandle.classList.add('resize-origin');
    dom.stage.style.setProperty('--active-resize-cursor', cursor);
    dom.stage.focus({ preventScroll: true });
    dom.stage.setPointerCapture(event.pointerId);
    dom.stage.classList.add('resizing');
    event.preventDefault();
    return;
  }
  const article = event.target.closest('.node');
  if (article && event.shiftKey && !isEditable(event.target)) {
    const id = article.dataset.node;
    setSelected(selectedNodes.has(id) ? [...selectedNodes].filter(item => item !== id) : [...selectedNodes, id]);
    dom.stage.focus({ preventScroll:true });
    event.preventDefault();
    return;
  }
  const commentPointer = event.target.closest('.comment-pointer');
  if (commentPointer) {
    const graph = project();
    const node = graph.nodes.find(item => item.id === article.dataset.node);
    selectNode(node.id);
    pointerMode = { type:'comment-pointer', pointerId:event.pointerId, startX:event.clientX, startY:event.clientY,
      graph, node, article, pointer:commentPointer, originalAngle:node.pointerAngle, restoreAngle:captureFields(node, ['pointerAngle']) };
    dom.stage.setPointerCapture(event.pointerId);
    dom.stage.focus({ preventScroll:true });
    event.preventDefault();
    return;
  }
  const arrow = event.target.closest('[data-connect-from]');
  if (arrow) {
    const source = project().nodes.find(node => node.id === arrow.dataset.connectFrom);
    if (!source) return;
    const item = arrow.dataset.connectItem === undefined ? null : Number(arrow.dataset.connectItem);
    if (item === null) selectNode(source.id);
    else selectListItem(source, item);
    const wire = (item === null ? outputKind(source) : resultArtifact(source, item)?.kind) || 'result';
    pointerMode = {
      type: 'connect', pointerId: event.pointerId, from: arrow.dataset.connectFrom, item,
      startX: event.clientX, startY: event.clientY
    };
    arrow.classList.add('connecting');
    dom.stage.focus({ preventScroll: true });
    dom.stage.setPointerCapture(event.pointerId);
    dom.draft.innerHTML = `<path class="wire-${wire}"/>`;
    event.preventDefault();
    return;
  }
  if (event.target.closest('.inspector-mini, .zoom-controls, [data-edge-id]')) return;
  const resultTile = event.target.closest('.result-tile');
  const videoToolbar = event.target.closest('[data-video-toolbar]');
  if (resultTile && !videoToolbar && !event.target.closest('.result-item-actions')) {
    const graph = project();
    const list = graph.nodes.find(node => node.id === article?.dataset.node);
    const item = Number(resultTile.dataset.resultChoice);
    const artifact = list && resultArtifact(list, item);
    const movable = isVisualMedia(artifact) || (artifact?.kind === 'text' && !listTextUsesPointer(event, graph.view.zoom));
    if (list?.status !== 'running' && movable) {
      pointerMode = { type:'result-item', pointerId:event.pointerId, id:list.id, graph, item, artifact,
        entry:resultTile.parentElement, startX:event.clientX, startY:event.clientY };
      return;
    }
  }
  const listEntry = event.target.closest('[data-result-item]');
  if (!listEntry && (!article || !selectedNodes.has(article.dataset.node) || event.altKey)) selectNode(article?.dataset.node || null);
  const chip = event.target.closest('[data-chip-node]');
  const title = event.target.closest('.node-title');
  const text = event.target.closest('.prompt-text, .note-body');
  const noteBody = text?.classList.contains('note-body');
  if ((!chip && event.target.closest('button')) || videoToolbar || (isEditable(event.target) && !text)) return;
  const textHit = text && !event.altKey ? textareaPointerHit(text, event, project().view.zoom) : null;
  if (textHit === 'text' || textHit === 'scrollbar') {
    // Start a fresh native selection when dragging from an already selected word.
    if (!event.shiftKey && text.selectionStart !== text.selectionEnd) text.setSelectionRange(text.selectionStart, text.selectionStart);
    if (noteBody && textHit === 'text') {
      pointerMode = { type:'note-text-selection', pointerId:event.pointerId };
      dom.stage.classList.add('selecting-note-text');
    }
    return;
  }
  const noteHint = textHit === 'hint-tail' ? text
    : event.altKey ? null : noteHintDragTarget(event.target, event.clientX, event.clientY);
  const node = project().nodes.find(item => item.id === article?.dataset.node);
  if (node && (text || event.target.closest('[data-drag-node]'))) {
    const graph = project();
    const members = graph.nodes.filter(item => item !== node && selectedNodes.has(item.id));
    pointerMode = {
      type: 'node', pointerId: event.pointerId, id: node.id, graph, before: captureGeometry([node, ...members]),
      startX: event.clientX, startY: event.clientY, x: node.x, y: node.y, moved:false, duplicate:event.altKey,
      renameTitle: title && !event.altKey && !event.ctrlKey && !event.metaKey ? title : null,
      commentLabel: !event.altKey && !event.ctrlKey && !event.metaKey ? event.target.closest('.comment-text[readonly]') : null,
      noteHint,
      listItem: !event.altKey && members.length === 0 ? standaloneListItem(node, inputArtifact) : null,
      pointerSample: { x:event.clientX, y:event.clientY, time:event.timeStamp },
      members: members.map(item => ({ node:item, x:item.x, y:item.y }))
    };
  }
  if (text && !noteBody && !event.altKey) return;
  event.preventDefault();
  dom.stage.focus({ preventScroll: true });
}

function measureResize(node, article, direction) {
  const card = article.querySelector(':scope > .video-card > .video-picture') || article.querySelector('.node-card');
  const [xSide, ySide] = resizeDirections[direction];
  return { x: node.x, y: node.y, width: card.offsetWidth, height: card.offsetHeight, xSide, ySide };
}

function resizeNode(node, article, frame, dx, dy) {
  const { xSide, ySide } = frame;
  const width = frame.width + dx * xSide;
  const height = frame.height + dy * ySide;
  const minimum = minCardSize[node.type];
  const media = article.querySelector(':scope > .image-card img, :scope > .video-card video');
  const naturalWidth = media?.naturalWidth || media?.videoWidth;
  const naturalHeight = media?.naturalHeight || media?.videoHeight;
  if (naturalWidth && naturalHeight) {
    const frame = media.parentElement;
    const borderX = frame.offsetWidth - frame.clientWidth;
    const borderY = frame.offsetHeight - frame.clientHeight;
    const ratio = naturalWidth / naturalHeight;
    const min = Math.min(minimum.height - borderY, (minimum.width - borderX) / ratio);
    const max = Math.min(1600 - borderY, (2000 - borderX) / ratio);
    const projected = xSide && ySide
      ? ((width - borderX) * ratio + height - borderY) / (ratio * ratio + 1)
      : xSide ? (width - borderX) / ratio : height - borderY;
    const size = Math.min(max, Math.max(Math.min(min, max), projected));
    node.width = Math.round(size * ratio + borderX);
    node.height = Math.round(size + borderY);
  } else {
    node.width = Math.round(Math.min(2000, Math.max(minimum.width, width)));
    node.height = Math.round(Math.min(1600, Math.max(minimum.height, height)));
  }
  const anchor = side => (1 - side) / 2;
  node.x = frame.x + (frame.width - node.width) * anchor(xSide);
  node.y = frame.y + (frame.height - node.height) * anchor(ySide);
  article.querySelector('.prompt-text')?.style.removeProperty('height');
  article.style.left = `${node.x}px`;
  article.style.top = `${node.y}px`;
  article.style.width = `${node.width}px`;
  article.style.setProperty('--card-height', `${node.height}px`);
  article.classList.add('resized');
  renderEdges();
}

function nodeBounds(article) {
  return {
    id: article.dataset.node,
    x: Number.parseFloat(article.style.left),
    y: Number.parseFloat(article.style.top),
    width: article.offsetWidth,
    height: article.offsetHeight
  };
}

function linkedPortRails(id) {
  const graph = project();
  const edges = graph.edges.filter(edge => edge.from === id || edge.to === id);
  const rails = new Map();
  for (const edge of edges) {
    const movingSource = edge.from === id;
    const targetId = movingSource ? edge.to : edge.from;
    const anchor = edge.fromItem == null ? null : portWorld(edge.from, null, edge.fromItem);
    const sourceNode = anchor && graph.nodes.find(node => node.id === edge.from);
    const sourceOffset = sourceNode ? anchor.y - sourceNode.y : NODE_CHIP_CENTER;
    const matches = rails.get(targetId) || [];
    matches.push({
      edgeId: edge.id,
      movingOffset: movingSource ? sourceOffset : NODE_CHIP_CENTER,
      targetOffset: movingSource ? NODE_CHIP_CENTER : sourceOffset
    });
    rails.set(targetId, matches);
  }
  return rails;
}

function onPointerMove(event) {
  if (!pointerMode && dom.stage.contains(event.target)) {
    lastCanvasPoint = { x:event.clientX, y:event.clientY };
    const note = event.target.closest('.note-body');
    if (note) note.classList.toggle('over-note-text', textareaPointerHit(note, event, project().view.zoom) === 'text');
  }
  if (pointerMode?.pointerId !== event.pointerId) return;
  const mode = pointerMode;
  if (mode.type === 'note-text-selection' || mode.type === 'note-hint-selection') return;
  const view = project().view;
  const dx = event.clientX - mode.startX;
  const dy = event.clientY - mode.startY;
  if (mode.type === 'result-item') { dragResultItem(event, mode, dx, dy); return; }
  if (mode.type === 'comment-pointer') {
    if (!mode.moved && Math.hypot(dx, dy) < 4) return;
    mode.moved = true;
    aimCommentPointer(event, mode, Math.min(7 / view.zoom, 9));
    return;
  }
  if (mode.type === 'marquee') {
    if (!mode.moved && Math.hypot(dx, dy) < 4) return;
    mode.moved = true;
    const x = Math.min(mode.startX, event.clientX), y = Math.min(mode.startY, event.clientY);
    const bounds = stagePoint(x, y);
    const width = Math.abs(dx), height = Math.abs(dy);
    const box = $('#marquee');
    Object.assign(box.style, { left:`${bounds.x}px`, top:`${bounds.y}px`, width:`${width}px`, height:`${height}px` });
    box.hidden = false;
    setSelected([...dom.nodes.children].filter(article => {
      const r = article.getBoundingClientRect();
      return r.left < x + width && r.right > x && r.top < y + height && r.bottom > y;
    }).map(article => article.dataset.node));
    return;
  }
  if (mode.type === 'pan') {
    if (!mode.moved && Math.hypot(dx, dy) < 4) return;
    mode.moved = true;
    dom.stage.classList.add('panning');
    view.x = mode.x + dx;
    view.y = mode.y + dy;
    applyView();
  }
  if (mode.type === 'node' || mode.type === 'resize') {
    const p = project();
    let node = p.nodes.find(n => n.id === mode.id);
    let el = node && [...dom.nodes.children].find(item => item.dataset.node === node.id);
    if (!el) return;
    if (mode.type === 'resize') {
      if (dx || dy) resizeNode(node, el, mode.frame, dx / view.zoom, dy / view.zoom);
      return;
    }
    if (!mode.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      mode.moved = true;
      if (mode.noteHint?.isConnected && -dx > Math.abs(dy)) {
        event.preventDefault();
        mode.type = 'note-hint-selection';
        dom.stage.classList.add('selecting-note-text');
        dom.stage.setPointerCapture(event.pointerId);
        mode.noteHint.focus({ preventScroll:true });
        mode.noteHint.select();
        return;
      }
      for (const [article, animation] of separationAnimations) {
        if (article === el || mode.members.some(member => member.node.id === article.dataset.node)) animation.finish();
      }
      if (!selectedNodes.has(node.id)) selectNode(node.id);
      if (mode.duplicate) {
        node = duplicateNode(node, node);
        p.nodes.push(node);
        mode.created = node;
        mode.id = node.id;
        setSelected([node.id]);
        dom.stage.querySelector('.inspector-mini')?.remove();
        renderCanvas();
        if (node.type === 'subspace') renderProjectList();
        el = dom.nodes.querySelector(`[data-node="${CSS.escape(node.id)}"]`);
      }
      dom.stage.focus({ preventScroll: true });
      dom.stage.setPointerCapture(event.pointerId);
      dom.stage.classList.add('moving-node');
    }
    event.preventDefault();
    const sample = mode.pointerSample;
    const elapsed = event.timeStamp - sample.time;
    const speed = Math.hypot(event.clientX - sample.x, event.clientY - sample.y) / Math.max(1, Math.min(100, elapsed));
    mode.pointerSpeed = mode.pointerSpeed === undefined || elapsed > 100 ? speed : .35 * mode.pointerSpeed + .65 * speed;
    mode.pointerSample = { x:event.clientX, y:event.clientY, time:event.timeStamp };
    const proposed = { ...nodeBounds(el), x: mode.x + dx / view.zoom, y: mode.y + dy / view.zoom };
    const targets = event.altKey ? []
      : [...dom.nodes.children].filter(item => !selectedNodes.has(item.dataset.node)).map(nodeBounds);
    mode.alignment = event.altKey ? null : alignNode(proposed, targets, mode.alignment, view, {
      width: dom.stage.clientWidth, height: dom.stage.clientHeight
    }, linkedPortRails(node.id), mode.pointerSpeed);
    renderAlignmentGuides(mode.alignment, view);
    const place = (axis) => {
      const match = mode.alignment?.[axis];
      return match?.locked ? match.position : Math.round((match?.corrected ?? proposed[axis]) * 1000) / 1000;
    };
    node.x = place('x');
    node.y = place('y');
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;
    for (const member of mode.members) {
      member.node.x = member.x + node.x - mode.x;
      member.node.y = member.y + node.y - mode.y;
      const article = dom.nodes.querySelector(`[data-node="${CSS.escape(member.node.id)}"]`);
      article.style.left = `${member.node.x}px`;
      article.style.top = `${member.node.y}px`;
    }
    if (mode.listItem) updateListDrop(mode, el, event);
    renderEdges();
  }
  if (mode.type === 'connect') {
    if (Math.hypot(dx, dy) < 4 && !mode.moved) return;
    mode.moved = true;
    const source = portWorld(mode.from, null, mode.item);
    if (!source) return;
    const a = { x: source.x * view.zoom + view.x, y: source.y * view.zoom + view.y };
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    const target = hit?.closest('[data-input-port]');
    const sourceNode = project().nodes.find(node => node.id === mode.from);
    const targetNode = target && project().nodes.find(node => node.id === target.dataset.chipNode);
    const compatible = targetNode && targetNode !== sourceNode && !inputConnectionProblem(sourceNode, target.dataset.inputPort, targetNode, project(), mode.item);
    const highlighted = compatible ? target : null;
    if (mode.target !== highlighted) {
      mode.target?.classList.remove('connection-target');
      highlighted?.classList.add('connection-target');
      mode.target = highlighted;
    }
    const b = highlighted
      ? { x: highlighted.getBoundingClientRect().left, y: highlighted.getBoundingClientRect().top + highlighted.getBoundingClientRect().height / 2 }
      : { x: event.clientX, y: event.clientY };
    dom.draft.firstElementChild?.setAttribute('d', curve(a, stagePoint(b.x, b.y)));
  }
}

function completeConnection(event, mode) {
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  if (!mode.moved || !dom.stage.contains(hit)) return;
  const p = project();
  const source = p.nodes.find(n => n.id === mode.from);
  const target = hit.closest('[data-input-port]');
  if (!target) {
    if (outputKind(source) && isBlankCanvas(hit)) {
      showAgentConnectionMenu(p, source, event.clientX, event.clientY, mode.item);
    }
    return;
  }
  if (mode.from === target.dataset.chipNode) return;
  const targetNode = p.nodes.find(node => node.id === target.dataset.chipNode);
  const issue = inputConnectionProblem(source, target.dataset.inputPort, targetNode, p, mode.item);
  if (issue) {
    toast(issue);
    return;
  }
  const edge = { id:uid('edge'), from:mode.from, to:target.dataset.chipNode, toPort:target.dataset.inputPort,
    ...(mode.item === null ? {} : { fromItem:mode.item }) };
  if (p.edges.some(e => e.from === edge.from && e.to === edge.to && e.toPort === edge.toPort && e.fromItem === edge.fromItem)) return;
  const replaced = prior => edge.toPort !== 'data' && prior.to === edge.to && prior.toPort === edge.toPort;
  const removed = indexedItems(p.edges, replaced);
  if (removed.length) p.edges = p.edges.filter(prior => !replaced(prior));
  p.edges.push(edge);
  rememberUndo(p, () => {
    p.edges = p.edges.filter(prior => prior.id !== edge.id);
    restoreIndexed(p.edges, removed);
  });
  refreshAgentNumbers(p);
  renderEdges();
  persist();
}

function inputConnectionProblem(source, port, target, graph, item) {
  const kind = outputKind(source);
  const incompatible = 'These ports are incompatible.';
  if (port === 'input') return ['agent','subspace'].includes(source?.type) ? '' : incompatible;
  if (!kind || !['data','output'].includes(port)) return incompatible;
  if (target?.type !== 'agent') return '';
  const provider = state.agents.find(agent => agent.id === target.agentId)?.provider;
  const artifact = inputArtifact(source, graph, item) || { kind };
  return agentInputProblem(provider, artifact, serverEndpoints.get(provider), target.imageInputMode);
}

function finishPointer(event) {
  const mode = pointerMode;
  if (!mode || (event && mode.pointerId !== event.pointerId)) return;
  pointerMode = null;
  renderAlignmentGuides(null);
  const listEdited = (mode.listItem || mode.type === 'result-item') && finishListDrag(event, mode);
  mode.preview?.remove();
  if (!listEdited) mode.listInsertion?.close();
  mode.entry?.classList.remove('result-item-dragging');
  mode.listDrop?.classList.remove('list-drop-active');
  if (mode.type === 'connect' && event?.type === 'pointerup') completeConnection(event, mode);
  if (mode.type === 'connect') outputHandle(mode.from, mode.item)?.classList.remove('connecting');
  mode.target?.classList.remove('connection-target');
  mode.resizeHandle?.classList.remove('resize-origin');
  if (mode.type === 'marquee') {
    $('#marquee').hidden = true;
  }
  if (mode.type === 'pan' && !mode.moved && event?.type === 'pointerup') {
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (mode.menuOnClick && isBlankCanvas(hit)) showCanvasAddMenu(event.clientX, event.clientY);
    else if (mode.nodeMenuId && hit?.closest('.node')?.dataset.node === mode.nodeMenuId) {
      const anchor = { getBoundingClientRect: () => ({ left:event.clientX, bottom:event.clientY }) };
      if (mode.menuItem === undefined) openNodeMenu(mode.nodeMenuId, anchor);
      else if (hit.closest('[data-result-item]')?.dataset.resultItem === mode.menuItem) {
        openListItemMenu(mode.nodeMenuId, Number(mode.menuItem), anchor);
      }
    }
  }
  if (!listEdited) {
    const moved = mode.type === 'resize' || (mode.type === 'node' && mode.moved);
    const group = mode.type === 'node' && !mode.created && mode.moved ? [mode.id, ...mode.members.map(member => member.node.id)] : [];
    const displaced = moved && mode.graph === project() ? resolveCanvasOverlaps([mode.id, ...group], group) : [];
    if (mode.created) rememberInsertion(mode.graph, [mode.created], displaced.filter(snapshot => snapshot.node !== mode.created));
    else if (mode.before) rememberGeometry(mode.graph, [...mode.before,
      ...displaced.filter(snapshot => !mode.before.some(original => original.node === snapshot.node))]);
    if (moved || (mode.type === 'pan' && mode.moved)) persist();
  }
  if (mode.type === 'comment-pointer') {
    if (mode.moved && event?.type === 'pointerup') aimCommentPointer(event, mode, 0);
    if (mode.node.pointerAngle !== mode.originalAngle) {
      rememberUndo(mode.graph, mode.restoreAngle);
      persist();
    }
    Promise.allSettled(mode.pointer.getAnimations().map(animation => animation.finished)).then(() => {
      if (pointerMode?.pointer !== mode.pointer && !mode.pointer.getAnimations().length) mode.pointer.classList.remove('aiming');
    });
  }
  if (dom.stage.hasPointerCapture(mode.pointerId)) dom.stage.releasePointerCapture(mode.pointerId);
  dom.stage.classList.remove('panning', 'moving-node', 'resizing', 'dragging-result', 'selecting-note-text');
  scheduleCollisionCheck();
  dom.draft.innerHTML = '';
  const editableLabel = mode.renameTitle || mode.commentLabel;
  if (mode.type === 'node' && !mode.moved && event?.type === 'pointerup' && editableLabel?.isConnected
    && Math.hypot(event.clientX - mode.startX, event.clientY - mode.startY) < 4
    && editableLabel.contains(document.elementFromPoint(event.clientX, event.clientY))) {
    if (mode.commentLabel) focusComment(mode.id);
    else beginNodeRename(mode.renameTitle.closest('[data-chip-node]'), event);
  }
}

function bindProjectList() {
  const list = $('#projectList');
  const dragType = 'application/x-orbit-project';
  let dragged = null;
  let highlighted = null;

  function highlight(target) {
    if (highlighted === target) return;
    highlighted?.classList.remove('project-drop-active');
    highlighted = target;
    highlighted?.classList.add('project-drop-active');
  }

  function finishDrag() {
    dragged = null;
    highlight(null);
    list.classList.remove('project-dragging');
  }

  function destination(event) {
    return event.target.closest('[data-folder-drop]') || list.querySelector('.project-root-drop');
  }

  function showStorageMenu(event) {
    const row = event.target.closest('[data-local-folder], [data-project-folder], [data-subspace-id], [data-project-root-toggle], [data-project-id]');
    if (!row) return;
    const space = row.dataset.subspaceId;
    const projectId = row.dataset.projectRootToggle || row.dataset.projectId;
    const project = state.projects.find(item => item.id === projectId);
    const label = space ? 'Remove Subspace' : project ? 'Remove Space' : 'Remove folder';
    const action = space ? () => confirmSubspaceRemoval(space) : project ? () => confirmProjectRemoval(project) : () => confirmFolderRemoval(row);
    event.preventDefault();
    const bounds = row.getBoundingClientRect();
    openMenu([{icon:'trash', label, danger:true, action}], event.type === 'contextmenu' ? event.clientX : bounds.left,
      event.type === 'contextmenu' ? event.clientY : bounds.bottom);
    contextMenu.querySelector('.menu-item')?.focus({ preventScroll:true });
  }
  list.addEventListener('contextmenu', showStorageMenu);
  list.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) showStorageMenu(event);
  });

  list.addEventListener('click', event => {
    const rootToggle = event.target.closest('[data-project-root-toggle]');
    if (rootToggle) {
      const p = state.projects.find(item => item.id === rootToggle.dataset.projectRootToggle);
      p.rootCollapsed = !p.rootCollapsed;
      rootToggle.setAttribute('aria-expanded', String(!p.rootCollapsed));
      rootToggle.closest('.project-row').nextElementSibling.hidden = p.rootCollapsed;
      persist();
      return;
    }
    const localToggle = event.target.closest('[data-local-folder]');
    if (localToggle) {
      const p = state.projects.find(item => item.id === localToggle.dataset.localProject);
      const folder = p.localFolders.find(item => item.id === localToggle.dataset.localFolder);
      folder.collapsed = !folder.collapsed;
      localToggle.setAttribute('aria-expanded', String(!folder.collapsed));
      localToggle.nextElementSibling.hidden = folder.collapsed;
      persist();
      return;
    }
    const spaceToggle = event.target.closest('[data-subspace-toggle]');
    if (spaceToggle) {
      const graph = state.projects.flatMap(root => [...graphTree(root)]).find(item => item.id === spaceToggle.dataset.subspaceToggle);
      graph.subspacesCollapsed = !graph.subspacesCollapsed;
      persist();
      renderProjectList();
      return;
    }
    const space = event.target.closest('[data-subspace-id]');
    if (space) { selectSubspace(space.dataset.subspaceId); return; }
    const toggle = event.target.closest('[data-project-folder]');
    if (toggle) {
      const folder = state.projectFolders.find(item => item.id === toggle.dataset.projectFolder);
      folder.collapsed = !folder.collapsed;
      toggle.setAttribute('aria-expanded', String(!folder.collapsed));
      document.getElementById(toggle.getAttribute('aria-controls')).hidden = folder.collapsed;
      persist();
      return;
    }
    const settings = event.target.closest('[data-project-settings]');
    if (settings) openProjectSettings(settings.dataset.projectSettings);
    const row = event.target.closest('[data-project-id]');
    if (row) selectProject(row.dataset.projectId);
  });

  list.addEventListener('dragstart', event => {
    const row = event.target.closest('.project-open[draggable="true"]');
    if (!row || !event.dataTransfer) return;
    dragged = state.projects.find(item => item.id === row.dataset.projectId);
    if (!dragged) return;
    event.dataTransfer.setData(dragType, dragged.id);
    event.dataTransfer.effectAllowed = 'move';
    list.classList.add('project-dragging');
  });
  list.addEventListener('dragover', event => {
    if (!dragged || !event.dataTransfer.types.includes(dragType)) return;
    event.preventDefault();
    const target = destination(event);
    const canMove = dragged.folderId !== (target.dataset.folderDrop || null);
    event.dataTransfer.dropEffect = canMove ? 'move' : 'none';
    highlight(canMove ? target : null);
  });
  list.addEventListener('dragleave', event => {
    if (!list.contains(event.relatedTarget)) highlight(null);
  });
  list.addEventListener('drop', event => {
    if (!dragged || event.dataTransfer.getData(dragType) !== dragged.id) return;
    event.preventDefault();
    const p = dragged;
    const folderId = destination(event).dataset.folderDrop || null;
    finishDrag();
    if (!state.projects.includes(p) || !moveProjectToFolder(p, folderId)) return;
    persist();
    renderProjectList();
  });
  window.addEventListener('dragend', finishDrag);
}

function bindDotSettings() {
  const button = $('#dotSettingsButton'), panel = $('#dotSettings');
  const sliders = [...panel.querySelectorAll('[data-dot-setting]')].map(input => ({
    input, setting:input.dataset.dotSetting, output:panel.querySelector(`output[for="${input.id}"]`)
  }));
  const close = () => { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); };
  function update(settings, save = true) {
    const next = normalizeDotSettings(settings);
    for (const { input, setting, output } of sliders) {
      const value = next[setting];
      input.value = value;
      if (!output) continue;
      const label = setting === 'size' ? `${value.toFixed(1)} px` : `${value}%`;
      if (output.value !== label) output.value = label;
      input.setAttribute('aria-valuetext', label);
    }
    dotGrid.setSettings(next);
    if (save) { state.dotGrid = next; persist(); }
  }
  button.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    button.setAttribute('aria-expanded', String(!panel.hidden));
  });
  panel.addEventListener('input', event => {
    if (event.target.matches('[data-dot-setting]')) {
      update(Object.fromEntries(sliders.map(({ input, setting }) => [setting, input.type === 'color' ? input.value : input.valueAsNumber])));
    }
  });
  $('#resetDotSettings').addEventListener('click', () => update(defaultDotSettings));
  panel.addEventListener('wheel', event => event.stopPropagation());
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !button.contains(event.target) && !panel.contains(event.target)) close();
  });
  button.parentElement.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) { close(); button.focus(); event.stopPropagation(); }
  });
  update(state.dotGrid, false);
}

function bindEvents() {
  bindPanelSizes($('.app-shell'), state, persist);
  bindDotSettings();
  $('#openCanvasFolderButton').addEventListener('click', () => openCanvasFolder(project().id));
  $('#newProjectButton').addEventListener('click', openNewProject);
  $('#newProjectFolderButton').addEventListener('click', openNewProjectFolder);
  $('#addAgentButton').addEventListener('click', openAddAgent);
  $('#agentList').addEventListener('click', event => {
    if (event.target.closest('[data-codex-setup]')) openCodexSetup();
    const cli = event.target.closest('[data-cli-setup]');
    if (cli) openCliSetup(cli.dataset.cliSetup);
    const server = event.target.closest('[data-agent-server-setup]');
    if (server) void openServerSetup(server.dataset.agentServerSetup);
  });
  bindProjectList();
  $('#addNodeButton').addEventListener('click', event => showAddNodeMenu(event.currentTarget));
  $('#fitViewButton').addEventListener('click', fitView);
  $('#zoomInButton').addEventListener('click', () => setZoom(project().view.zoom * 1.15));
  $('#zoomOutButton').addEventListener('click', () => setZoom(project().view.zoom / 1.15));
  $('#settingsButton').addEventListener('click', () => toast('General settings are not available yet.'));
  $('#addMachineButton').addEventListener('click', () => toast('Machine connections require a server connection.'));
  $('#toggleChatButton').addEventListener('click', () => $('#chatPanel').classList.toggle('open'));
  $('#collapseChat').addEventListener('click', event => {
    if (contextMenuAnchor?.id === 'chatAgentPicker') closeMenu();
    if (matchMedia('(max-width: 840px)').matches) {
      $('#chatPanel').classList.remove('open');
      $('#toggleChatButton').focus();
      return;
    }
    const collapsed = $('.app-shell').classList.toggle('chat-compact');
    const label = collapsed ? 'Expand chat' : 'Collapse chat';
    event.currentTarget.setAttribute('aria-expanded', String(!collapsed));
    event.currentTarget.setAttribute('aria-label', label);
    event.currentTarget.title = label;
  });
  $('#collapseSidebar').addEventListener('click', event => {
    const compact = $('.app-shell').classList.toggle('sidebar-compact');
    const label = compact ? 'Expand sidebar' : 'Collapse sidebar';
    event.currentTarget.setAttribute('aria-label', label);
    event.currentTarget.title = label;
  });
  $('#chatAgentPicker').addEventListener('click', event => showChatAgentPicker(event.currentTarget));
  $('#chatAgentPicker').addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    showChatAgentPicker(event.currentTarget);
  });
  $('#sendButton').addEventListener('click', sendMessage);
  $('#chatInput').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendMessage();
    }
  });
  $('#attachButton').addEventListener('click', () => $('#attachmentInput').click());
  $('#attachmentInput').addEventListener('change', event => {
    pendingFiles = [...event.target.files];
    $('#pendingAttachments').textContent = pendingFiles.map(file => file.name).join(', ');
    $('#pendingAttachments').classList.toggle('hidden', !pendingFiles.length);
  });
  $('#dictationButton').addEventListener('click', toggleChatDictation);
  $('#stopDictationButton').addEventListener('click', stopDictation);
  $('#voiceModeButton').addEventListener('click', openVoiceMode);
  document.addEventListener('copy', onCopy);
  document.addEventListener('paste', onPaste);
  window.addEventListener('dragover', event => {
    if (!hasDroppedFiles(event)) return;
    event.preventDefault();
    const onCanvas = dom.stage.contains(event.target);
    event.dataTransfer.dropEffect = onCanvas ? 'copy' : 'none';
    dom.stage.classList.toggle('file-drop-active', onCanvas);
  });
  window.addEventListener('dragleave', event => {
    if (!dom.stage.contains(event.relatedTarget)) dom.stage.classList.remove('file-drop-active');
  });
  window.addEventListener('drop', event => {
    if (!hasDroppedFiles(event)) return;
    event.preventDefault();
    dom.stage.classList.remove('file-drop-active');
    if (!dom.stage.contains(event.target) || !dom.modal.classList.contains('hidden')) return;
    importFiles([...event.dataTransfer.files], worldPoint(event.clientX, event.clientY), project());
  });
  dom.stage.addEventListener('pointerdown', onStagePointerDown);
  dom.stage.addEventListener('pointerleave', () => { lastCanvasPoint = null; });
  dom.stage.addEventListener('contextmenu', event => event.preventDefault());
  dom.stage.addEventListener('dragstart', event => {
    if (event.target.closest('.node')) event.preventDefault();
  });
  dom.stage.addEventListener('focusin', event => {
    if (event.target.matches('.comment-text')) {
      selectNode(event.target.dataset.nodeBody);
      event.target.readOnly = false;
    } else if (event.target.matches('.note-paper textarea')) selectNode(event.target.closest('.note').dataset.node);
  });
  dom.stage.addEventListener('focusout', event => {
    if (event.target.matches('.comment-text')) event.target.readOnly = true;
  });
  dom.stage.addEventListener('keydown', event => {
    if (!event.isComposing && event.target.matches('[data-note-hint]') && ['Backspace','Delete'].includes(event.key)) event.target.select();
    const closeCommentEditor = event.target.matches('.comment-text') && ['Enter','Escape'].includes(event.key);
    const closeNoteEditor = event.target.matches('.note-body') && event.key === 'Escape';
    if (!event.isComposing && (closeCommentEditor || closeNoteEditor)) {
      event.preventDefault();
      event.stopPropagation();
      dom.stage.focus({ preventScroll:true });
      return;
    }
    const picker = event.target.closest(agentPickerSelectors);
    if (picker && ['ArrowDown','ArrowUp'].includes(event.key)) {
      event.preventDefault();
      showAgentPicker(picker);
      return;
    }
    const heading = event.target.closest('[data-chip-node]');
    const entry = event.target.closest('[data-result-item]');
    if ((heading || entry) && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault();
      if (entry) openListItemMenu(entry.closest('.node').dataset.node, Number(entry.dataset.resultItem), entry);
      else openNodeMenu(heading.dataset.chipNode, heading);
      return;
    }
    const resizeHandle = event.target.closest('[data-resize-node]');
    if (!resizeHandle) return;
    const step = event.shiftKey ? 32 : 12;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    const article = resizeHandle.closest('.node');
    const node = project().nodes.find(item => item.id === article.dataset.node);
    if (!delta || !node) return;
    event.preventDefault();
    selectNode(node.id);
    separationAnimations.get(article)?.finish();
    const before = captureGeometry([node]);
    resizeNode(node, article, measureResize(node, article, resizeHandle.dataset.resizeNode), ...delta);
    const displaced = resolveCanvasOverlaps([node.id]);
    rememberGeometry(project(), [...before, ...displaced.filter(snapshot => snapshot.node !== node)]);
    persist();
  });
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', finishPointer);
  window.addEventListener('pointercancel', finishPointer);
  window.addEventListener('blur', () => {
    lastCanvasPoint = null;
    finishPointer();
    if (contextMenuAnchor) closeMenu();
  });
  window.addEventListener('resize', () => { if (contextMenuAnchor) closeMenu(); });
  dom.stage.addEventListener('wheel', onCanvasWheel, { passive: false });
  dom.stage.addEventListener('dblclick', event => {
    if (isBlankCanvas(event.target)) showCanvasAddMenu(event.clientX, event.clientY);
  });
  dom.stage.addEventListener('click', event => {
    if (event.target.closest('.zoom-controls') || (event.shiftKey && event.target.closest('.node'))) return;
    const picker = event.target.closest(agentPickerSelectors);
    if (picker) { showAgentPicker(picker); return; }
    const editPermissions = event.target.closest('[data-edit-permissions]');
    if (editPermissions) { openPermissionsEditor(editPermissions); return; }
    const step = event.target.closest('[data-iteration-step]');
    if (step) {
      if (step.disabled) return;
      const input = step.parentElement.querySelector('[data-agent-iterations]');
      input.valueAsNumber = agentIterations(input.valueAsNumber) + Number(step.dataset.iterationStep);
      changeAgentSetting(input);
      return;
    }
    const run = event.target.closest('[data-run-node]');
    const stop = event.target.closest('[data-stop-result]');
    const upload = event.target.closest('[data-upload-image]');
    const del = event.target.closest('[data-delete-node]');
    const edge = findEdgeHit(event.target, event.clientX, event.clientY);
    const artifactAction = event.target.closest('[data-artifact-action]');
    const revealFile = event.target.closest('[data-reveal-node-file]');
    const subspaceFolder = event.target.closest('[data-open-subspace-folder]');
    const chip = event.target.closest('[data-chip-node]');
    const openSpace = event.target.closest('[data-open-subspace]');
    const listAdd = event.target.closest('[data-list-add]');
    const listRemove = event.target.closest('[data-list-remove]');
    const tile = event.target.closest('[data-result-choice]');
    if (chip && event.detail === 0) selectNode(chip.dataset.chipNode);
    else if (run) runNode(run.dataset.runNode, run);
    else if (stop) stopResult(stop.dataset.stopResult);
    else if (upload) handleReferenceUpload(upload.dataset.uploadImage);
    else if (revealFile) revealNodeFile(revealFile);
    else if (subspaceFolder) openCanvasFolder(subspaceFolder.dataset.openSubspaceFolder);
    else if (artifactAction) performArtifactAction(artifactAction);
    else if (openSpace) selectSubspace(openSpace.dataset.openSubspace);
    else if (listAdd) editList(listAdd);
    else if (listRemove) editList(listRemove, Number(listRemove.dataset.listRemove));
    else if (tile) {
      const article = tile.closest('.node');
      const node = project().nodes.find(item => item.id === article.dataset.node);
      const index = Number(tile.dataset.resultChoice);
      const toggle = event.target.closest('[data-feed-toggle]');
      selectListItem(node, index);
      if (toggle) toggleFeedText(toggle, resultItems(node)[index]);
      persist();
    }
    else if (del) removeNode(del.dataset.deleteNode);
    else if (event.target.closest('[data-inspector-close]')) dom.stage.querySelector('.inspector-mini')?.remove();
    else if (edge) {
      const graph = project();
      const matches = item => item.id === edge.dataset.edgeId;
      const removed = indexedItems(graph.edges, matches);
      if (!removed.length) return;
      graph.edges = graph.edges.filter(item => !matches(item));
      rememberUndo(graph, () => restoreIndexed(graph.edges, removed));
      dom.stage.focus({ preventScroll:true });
      persist();
      refreshAgentNumbers(graph);
      renderEdges();
    }
  });
  dom.stage.addEventListener('beforeinput', event => {
    if (event.target.matches('[data-note-hint]') && /^(insert|delete)/.test(event.inputType)) event.target.select();
  });
  dom.stage.addEventListener('input', event => {
    if (event.target.matches('[data-codex-efforts]')) { reasoningControl(event.target); return; }
    const body = event.target.closest('[data-node-body]');
    const itemText = event.target.closest('[data-result-text]');
    if (itemText) {
      const graph = project();
      const node = graph.nodes.find(entry => entry.id === itemText.closest('.node').dataset.node);
      const index = itemText.dataset.resultText;
      const artifact = index === '' ? node?.artifact : node?.results?.[Number(index)];
      if (artifact?.editable && artifact.text !== itemText.value) {
        rememberUndo(graph, captureFields(artifact, ['text']), itemText);
        artifact.text = itemText.value;
        const preview = itemText.closest('.feed-text')?.querySelector('.feed-text-preview');
        if (preview) { preview.textContent = artifact.text || 'Text…'; resizeFeedText(itemText); }
        persist();
      }
      return;
    }
    const node = body ? project().nodes.find(n => n.id === body.dataset.nodeBody) : currentNode();
    if (!node) return;
    if (body) {
      if (body.hasAttribute('data-note-hint')) {
        rememberUndo(project(), captureFields(node, ['body','noteHintDismissed']), body);
        node.noteHintDismissed = true;
        body.removeAttribute('data-note-hint');
      } else if (node.body !== body.value) rememberUndo(project(), captureFields(node, ['body']), body);
      node.body = body.value;
      if (body.matches('.prompt-text')) resizePrompt(body);
    } else if (event.target.id === 'inspectTitle') {
      renameNode(project(), node, event.target.value, event.target);
      return;
    } else if (event.target.id === 'inspectInstruction') {
      if (node.instruction !== event.target.value) rememberUndo(project(), captureFields(node, ['instruction']), event.target);
      node.instruction = event.target.value;
    } else return;
    persist();
  });
  dom.stage.addEventListener('change', event => {
    if (event.target.matches('[data-agent-iterations], [data-codex-efforts]')) {
      changeAgentSetting(event.target);
    }
  });
  let backdropPress = null;
  dom.modal.addEventListener('pointerdown', event => {
    backdropPress = event.target === dom.modal && event.button === 0
      ? { id:event.pointerId, x:event.clientX, y:event.clientY } : null;
  });
  dom.modal.addEventListener('pointerup', event => {
    if (backdropPress?.id !== event.pointerId || event.target !== dom.modal
      || Math.hypot(event.clientX - backdropPress.x, event.clientY - backdropPress.y) >= 4) backdropPress = null;
  });
  dom.modal.addEventListener('pointercancel', () => { backdropPress = null; });
  dom.modal.addEventListener('click', event => {
    const clickedBackdrop = event.target === dom.modal && backdropPress !== null;
    backdropPress = null;
    if (clickedBackdrop || event.target.closest('[data-close-modal]')) closeModal();
  });
  document.addEventListener('pointerdown', event => {
    if (contextMenu && !contextMenu.contains(event.target) && !contextMenuAnchor?.contains(event.target)
      && !event.target.closest('#addNodeButton')) closeMenu();
  });
  window.addEventListener('keydown', event => {
    scheduleWindowsPaste(event);
    if (event.key === 'F2' && !isEditable(event.target) && dom.stage.contains(document.activeElement) && currentNode()) {
      event.preventDefault();
      beginNodeRename(nodeChip(currentNode().id));
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey &&
      (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')) {
      if (!event.target.closest?.('.node-name-editor')) undoCanvas(event);
      return;
    }
    if (event.key === 'Escape') {
      closeMenu();
      if (pointerMode?.type === 'result-item') finishPointer();
      if (!dom.modal.classList.contains('hidden')) closeModal();
      else selectNode(null);
    }
    if (event.key === 'Delete' && dom.stage.contains(document.activeElement) && !isEditable(event.target)) {
      if (selectedList) deleteListItem(project(), selectedList, selectedList.activeResult);
      else if (selectedNodes.size) removeNodes(selectedNodes);
    }
  });
}

injectIcons();
bindEvents();
renderAll();
document.fonts.ready.then(() => dom.nodes.querySelectorAll('[data-feed-toggle]').forEach(syncFeedToggle));
setInterval(() => {
  for (const timer of dom.nodes.querySelectorAll('[data-elapsed-since]')) timer.textContent = elapsedTime(Number(timer.dataset.elapsedSince));
}, 1000);
const cliDiscovery = [...cliSetups].map(async ([provider, cli]) => {
  const status = await window.desktop?.[cli.check]?.().catch(() => 'unavailable');
  if (status) updateCliAvailability(provider, status);
  return {provider, status};
});
if (state.codexSetup === 'pending' && window.desktop?.codexConnectionStatus) {
  const codexDiscovery = window.desktop.codexConnectionStatus().catch(() => 'unavailable').then(status => ({provider:'Codex', status}));
  openAgentWelcome(Promise.all([codexDiscovery, ...cliDiscovery]));
} else window.desktop?.codexAvailable?.().then(available => {
  codexConnected = available && state.codexSetup !== 'later';
  renderAgentList();
}).catch(() => {});
for (const provider of serverSetups.keys()) {
  window.desktop?.agentServerStatus?.(provider).then(status => updateServerAvailability(provider, status)).catch(() => {});
  window.desktop?.agentServerConfig?.(provider).then(config => {
    if (config?.url && !serverEndpoints.has(provider)) serverEndpoints.set(provider, config.url);
  }).catch(() => {});
}
if (firstRun && project().nodes.length) requestAnimationFrame(fitView);
if (firstRun) persist(true);

window.WorkflowApp = Object.freeze({ setBackendAdapter, getState: () => structuredClone(state) });
