import { graphTree } from './subspaces.js';
import { edgeOutputSelection } from './artifacts.js';
import { isWorkspace } from './workspace-format.js';

export const STORAGE_KEY = 'agent-workflow.frontend.v1';
export const uid = (prefix) => `${prefix}-${crypto.randomUUID()}`;

const demoProject = {
  id: 'demo-project', name: 'Мой первый проект', folder: '', color: '#f4d052',
  view: { x: -10, y: 55, zoom: 0.79 },
  nodes: [
    { id: 'demo-prompt', type: 'prompt', x: 70, y: 80, title: 'Текстовый запрос', body: 'Придумай концепт фантастического персонажа и опиши его характер, одежду и окружение.' },
    { id: 'demo-reference', type: 'reference', x: 70, y: 455, title: 'Референс', image: '', imageName: '' },
    { id: 'demo-agent', type: 'agent', x: 445, y: 215, title: 'Codex', agentId: 'agent-codex', instruction: 'Собери результат на основе запроса и референса.' },
    { id: 'demo-result', type: 'result', x: 820, y: 245, title: 'Результат', content: '', status: 'idle' }
  ],
  edges: [
    { id: 'demo-edge-1', from: 'demo-prompt', to: 'demo-agent', toPort: 'prompt' },
    { id: 'demo-edge-2', from: 'demo-reference', to: 'demo-agent', toPort: 'reference' },
    { id: 'demo-edge-3', from: 'demo-agent', to: 'demo-result', toPort: 'input' }
  ],
  messages: []
};

const defaultProjectName = 'My first project';
const legacyNodeTitles = {
  prompt: ['текст', 'текстовый запрос', 'референс'],
  reference: ['изображение', 'референс'],
  result: ['результат']
};
const legacyEnglishTitles = { prompt: ['text prompt', 'prompt', 'reference'], reference: ['reference'] };
const legacyActivityText = new Map([
  ['Обрабатываю запрос…', 'Processing the request…'], ['Выполняю команду…', 'Running a command…'],
  ['Работаю с файлами…', 'Working with files…'], ['Ищу информацию…', 'Searching for information…'],
  ['Использую инструмент…', 'Using a tool…'], ['Генерирую изображение…', 'Generating an image…'],
  ['Подготавливаю результат для схемы…', 'Preparing the result for the canvas…'],
  ['Текст на холсте', 'Text on the canvas'], ['Изображение на холсте', 'Image on the canvas'],
  ['Файл на холсте', 'File on the canvas'], ['Проект на холсте', 'Project on the canvas']
]);

export function initialState() {
  const project = { ...emptyDemoProject(), mainName:'Main', localFolders:[] };
  return {
    version: 1, shortNodeLabels: true, uiLocale: 'en', activeProjectId: project.id,
    projects: [project], projectFolders: [],
    agents: [{ id: 'agent-codex', name: 'Codex', provider: 'Codex', connection: 'unconfigured' }]
  };
}

function emptyDemoProject() {
  return { id: demoProject.id, name: defaultProjectName, folder: '', folderId: null, color: '#a28cdb',
    view: { x: 0, y: 0, zoom: 1 }, nodes: [], edges: [], messages: [] };
}

export function loadState() {
  try {
    return hydrateState(localStorage.getItem(STORAGE_KEY));
  } catch { /* Start with a clean local model if browser storage is unavailable. */ }
  return initialState();
}

export function hydrateState(raw, fallback = initialState) {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (isWorkspace(parsed)) {
      parsed.projectFolders = Array.isArray(parsed.projectFolders)
        ? parsed.projectFolders.filter(folder => typeof folder?.id === 'string' && typeof folder.name === 'string')
        : [];
      const folderIds = new Set(parsed.projectFolders.map(folder => folder.id));
      parsed.projects.forEach(p => { p.nodes ||= []; p.edges ||= []; p.messages ||= []; p.view ||= { x: 20, y: 40, zoom: 0.8 }; });
      parsed.projects = parsed.projects.map(p => {
        const untouchedDemo = p.id === demoProject.id && p.name === demoProject.name
          && !p.folder && !p.folderId && !p.messages.length && JSON.stringify(p.nodes) === JSON.stringify(demoProject.nodes)
          && JSON.stringify(p.edges) === JSON.stringify(demoProject.edges);
        return untouchedDemo ? emptyDemoProject() : p;
      });
      for (const project of parsed.projects) {
        if (!folderIds.has(project.folderId)) project.folderId = null;
      }
      for (const graph of parsed.projects.flatMap(project => [...graphTree(project)])) {
        graph.edges ||= [];
        graph.messages ||= [];
        graph.view ||= { x: 0, y: 0, zoom: 1 };
        for (const node of graph.nodes) {
          if (node.type === 'note' && typeof node.title === 'string' && node.title.trim()) {
            node.body = [node.title, node.body].filter(Boolean).join('\n\n');
            node.title = '';
            delete node.customTitle;
          }
          if (node.type === 'result' && node.status === 'running') node.status = 'interrupted';
          if (node.type === 'list' && !Array.isArray(node.results)) {
            node.results = (Array.isArray(node.items) ? node.items : []).filter(item => typeof item === 'string' && item.trim())
              .map(text => ({ kind:'text', text, editable:true }));
            delete node.items;
          }
          if (node.type === 'result' && !node.results && Array.isArray(node.images) && node.images.length > 1) {
            const previousItem = node.images[node.activeImage] ? node.activeImage : node.images.length - 1;
            node.results = node.images;
            node.resultGridWidth = node.imageGridWidth;
            for (const edge of graph.edges) {
              if (edge.from === node.id && edgeOutputSelection(edge) === null) edge.fromItem = previousItem;
            }
            delete node.images;
            delete node.activeImage;
            delete node.imageGridWidth;
          }
          if (node.type === 'result' && !node.results && node.artifact?.kind === 'list'
            && Array.isArray(node.artifact.items) && node.artifact.items.length) {
            node.results = node.artifact.items.map(item => typeof item === 'string' ? { kind:'text', text:item } : item);
            delete node.artifact;
          }
        }
        graph.messages = (Array.isArray(graph.messages) ? graph.messages : []).filter(message => message && message.role !== 'progress');
        for (const message of graph.messages) {
          if (message.role !== 'activity') continue;
          if (message.status === 'running') message.status = 'interrupted';
          message.steps = (Array.isArray(message.steps) ? message.steps : []).filter(step => step?.kind === 'message' && typeof step.text === 'string');
        }
        const agents = new Set(graph.nodes.filter(node => node.type === 'agent').map(node => node.id));
        const connected = new Map();
        graph.edges = graph.edges.filter(edge => {
          if (!agents.has(edge.to) || !['prompt', 'reference', 'data'].includes(edge.toPort)) return true;
          edge.toPort = 'data';
          const sources = connected.get(edge.to) || new Set();
          const source = JSON.stringify([edge.from, edgeOutputSelection(edge)]);
          if (sources.has(source)) return false;
          sources.add(source);
          connected.set(edge.to, sources);
          return true;
        });
      }
      if (!parsed.shortNodeLabels || parsed.uiLocale !== 'en') {
        for (const project of parsed.projects) {
          if (project.id === demoProject.id && project.name === demoProject.name) project.name = defaultProjectName;
          for (const node of project.nodes) {
            if (typeof node.title !== 'string') continue;
            const title = node.title.trim().toLowerCase();
            if (legacyNodeTitles[node.type]?.includes(title)
              || (!parsed.shortNodeLabels && legacyEnglishTitles[node.type]?.includes(title))) node.title = '';
          }
          for (const message of project.messages) {
            if (message.role !== 'activity') continue;
            message.text = legacyActivityText.get(message.text) ?? message.text;
          }
        }
        parsed.shortNodeLabels = true;
        parsed.uiLocale = 'en';
      }
      const activeRoot = parsed.projects.find(project => project.id === parsed.activeProjectId) || parsed.projects[0];
      parsed.activeProjectId = activeRoot.id;
      if (activeRoot.id === parsed.activeSubspaceId || ![...graphTree(activeRoot)].some(graph => graph.id === parsed.activeSubspaceId)) {
        parsed.activeSubspaceId = null;
      }
      return parsed;
    }
  } catch { /* Ignore invalid data. */ }
  return fallback();
}

export function saveState(state) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); return true; }
  catch { return false; }
}

export function newProject(name, projectParent = '', mainName = 'Main') {
  return { id: uid('project'), name: name.trim() || 'New project', folder: '', folderId: null, projectParent,
    mainName: mainName.trim() || 'Main', localFolders: [], color: '#a28cdb',
    view: { x: 0, y: 0, zoom: 1 }, nodes: [], edges: [], messages: [] };
}

export function newNode(type, x, y, agentId = null) {
  const base = { id: uid('node'), type, x: Math.round(x), y: Math.round(y) };
  if (['prompt', 'comment', 'note'].includes(type)) return { ...base, title: '', body: '' };
  if (type === 'reference') return { ...base, title: '', image: '', imageName: '' };
  if (type === 'agent') return { ...base, title: '', agentId, instruction: '' };
  if (type === 'list') return { ...base, title: '', results: [] };
  if (type === 'group') return { ...base, title: '' };
  if (['file', 'project', 'audio', 'video'].includes(type)) return { ...base, title: '', artifact: null };
  if (type === 'subspace') {
    return { ...base, title: '', space: { id: base.id, name: 'Subspace', fitOnOpen: true, view: { x: 0, y: 0, zoom: 1 },
      nodes: [newNode('input', 45, 160), newNode('output', 595, 160)], edges: [], messages: [] } };
  }
  return { ...base, title: '', content: '', status: 'idle' };
}
