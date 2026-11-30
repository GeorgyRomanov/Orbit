import { edgeOutputSelection, resultArtifact, resultItems } from './artifacts.js';
import { newNode } from './store.js';

export function isVisualMedia(artifact) {
  return artifact?.kind === 'image' || artifact?.kind === 'video';
}

function isFeedItem(artifact) { return artifact.kind === 'text' || artifact.kind === 'audio'; }

export function isFeedList(items) { return items.every(isFeedItem); }

const itemNodeTypes = { text:'prompt', image:'reference', audio:'audio', video:'video', file:'file', project:'project' };

export function acceptsListItems(node, incoming, groupKind) {
  const items = resultItems(node);
  if (node.type !== 'list' && !items.length && node.artifact?.kind !== 'list') return false;
  const kind = incoming[0]?.kind;
  if (!Object.hasOwn(itemNodeTypes, kind) || !incoming.every(item => item.kind === kind)) return false;
  if (groupKind) return Boolean(node.explicitOutput && groupKind === kind);
  return (!node.outputArtifactKind || node.outputArtifactKind === kind) && items.every(item => item.kind === kind);
}

export function acceptsListItem(node, artifact, groupKind) {
  return acceptsListItems(node, [artifact], groupKind);
}

export function standaloneListItem(node, read) {
  if (!node || node.status === 'running' || !['prompt', 'reference', 'result', 'video', 'audio', 'file', 'project'].includes(node.type)) return null;
  const artifact = read(node);
  if (!Object.hasOwn(itemNodeTypes, artifact?.kind)) return null;
  if (artifact?.kind === 'text') return node.type === 'prompt' ? { ...artifact, editable:true } : artifact;
  return artifact;
}

export function nodeForListItem(artifact, point) {
  if (!Object.hasOwn(itemNodeTypes, artifact?.kind)) return null;
  const node = newNode(itemNodeTypes[artifact.kind], point.x, point.y);
  if (artifact.kind === 'image') {
    Object.assign(node, { image:artifact.image, imageName:artifact.name, imagePath:artifact.path });
  } else if (artifact.kind === 'text') node.body = artifact.text;
  else node.artifact = artifact;
  return node;
}

const singletonFields = ['results', 'activeResult', 'resultGridWidth', 'width', 'height'];
const referenceFields = ['image', 'imageName', 'imagePath'];
export const resultListFields = ['artifact', 'type', 'status', 'body', 'images', 'activeImage', ...singletonFields, ...referenceFields];

function uniqueEdges(edges) {
  const keys = new Set();
  return edges.filter(edge => {
    const key = JSON.stringify([edge.from, edgeOutputSelection(edge), edge.to, edge.toPort]);
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
}

function writeItems(list, items) {
  if (items.length !== 1 || list.type === 'list' || list.explicitOutput) {
    list.results = items;
    if (items.length || list.type === 'list') delete list.artifact;
    else list.artifact = { kind:'list', items:[] };
  } else {
    list.artifact = items[0];
    for (const field of singletonFields) delete list[field];
  }
}

export function shiftListItemEdges(graph, list, at, count) {
  if (Number.isInteger(list.activeResult) && list.activeResult >= at) list.activeResult += count;
  graph.edges = graph.edges.map(edge => edge.from === list.id && Number.isInteger(edge.fromItem) && edge.fromItem >= at
    ? { ...edge, fromItem:edge.fromItem + count } : edge);
}

export function insertListItems(graph, list, items, index = 0, groupKind) {
  if (!acceptsListItems(list, items, groupKind)) return false;
  const current = resultItems(list);
  shiftListItemEdges(graph, list, index, items.length);
  list.results = [...current.slice(0, index), ...items, ...current.slice(index)];
  delete list.artifact;
  return true;
}

export function removeListItem(graph, list, index) {
  const remaining = resultItems(list).filter((_, item) => item !== index);
  list.results = remaining;
  if (list.type === 'result') {
    delete list.images;
    delete list.activeImage;
    if (!remaining.length) list.artifact = { kind:'list', items:[] };
    else if (list.artifact?.kind === 'list') delete list.artifact;
  }
  graph.edges = graph.edges.filter(edge => edge.from !== list.id || edge.fromItem !== index);
  if (list.activeResult === index) delete list.activeResult;
  shiftListItemEdges(graph, list, index + 1, -1);
}

export function extractListItem(graph, list, index, point) {
  const artifact = resultArtifact(list, index);
  const items = resultItems(list);
  if (artifact?.kind !== 'text' && (!isVisualMedia(artifact) || items.length < 2)) return null;
  const node = nodeForListItem(artifact, point);
  const rest = items.filter((_, item) => item !== index);
  if (list.activeResult === index) delete list.activeResult;
  else if (list.activeResult > index) list.activeResult--;
  writeItems(list, rest);
  graph.nodes = [...graph.nodes, node];
  graph.edges = uniqueEdges(graph.edges.map(edge => {
    if (edge.from !== list.id || edge.fromItem == null) return edge;
    const { fromItem, ...base } = edge;
    if (fromItem === index) return { ...base, from: node.id };
    return rest.length === 1 && list.type !== 'list' && !list.explicitOutput
      ? base : { ...base, fromItem: fromItem < index ? fromItem : fromItem - 1 };
  }));
  return node;
}

export function appendListItem(graph, list, source, artifact, firstArtifact, at, groupKind) {
  const existing = resultItems(list);
  const makesList = list.type !== 'list' && !existing.length && firstArtifact?.kind === artifact.kind;
  const items = makesList ? [firstArtifact] : existing;
  if (!makesList && !acceptsListItem(list, artifact, groupKind)) return false;
  const upstream = new Set([list.id]);
  const reachable = [list.id];
  for (const id of reachable) {
    for (const edge of graph.edges) {
      if (edge.to !== id || edge.from === source.id || upstream.has(edge.from)) continue;
      upstream.add(edge.from);
      reachable.push(edge.from);
    }
  }
  const successors = graph.edges.filter(edge => edge.from === source.id && edge.to !== list.id);
  if (successors.some(edge => upstream.has(edge.to))) return false;
  if (makesList) {
    list.type = 'result';
    list.status = 'complete';
    delete list.body;
    for (const field of referenceFields) delete list[field];
  }
  const defaultIndex = groupKind && isFeedItem(artifact) ? items.findIndex(item => item.kind === groupKind)
    : groupKind ? items.findLastIndex(item => item.kind === groupKind) + 1
    : isFeedItem(artifact) && isFeedList(items) ? 0 : items.length;
  const index = Number.isInteger(at) ? Math.max(0, Math.min(at, items.length)) : defaultIndex;
  const combined = [...items];
  combined.splice(index, 0, artifact);
  if (Number.isInteger(list.activeResult) && list.activeResult >= index) list.activeResult++;
  writeItems(list, combined);
  graph.nodes = graph.nodes.filter(node => node !== source);
  graph.edges = uniqueEdges(graph.edges.flatMap(edge => {
    if (edge.to === source.id) return [];
    if (edge.from === list.id && makesList && edgeOutputSelection(edge) === null) return [{ ...edge, fromItem:index === 0 ? 1 : 0 }];
    if (edge.from === list.id && Number.isInteger(edge.fromItem) && edge.fromItem >= index) return [{ ...edge, fromItem:edge.fromItem + 1 }];
    if (edge.from !== source.id) return [edge];
    return edge.to === list.id ? [] : [{ ...edge, from:list.id, fromItem:index }];
  }));
  return true;
}
