const histories = new WeakMap();
const maxUndoSteps = 100;
const typingPause = 750;
const geometryFields = ['x','y','width','height'];

export function rememberUndo(graph, restore, editTarget = null) {
  let history = histories.get(graph);
  if (!history) histories.set(graph, history = []);
  const now = Date.now();
  const previous = history.at(-1);
  if (editTarget && previous?.editTarget === editTarget && now - previous.time < typingPause) {
    previous.time = now;
    return;
  }
  history.push({ restore, editTarget, time: now });
  if (history.length > maxUndoSteps) history.shift();
}

export function applyUndo(graph) {
  const history = histories.get(graph);
  const latest = history?.pop();
  if (!latest) return false;
  if (history.length) history.at(-1).time = 0;
  latest.restore();
  return true;
}

export function captureFields(item, keys) {
  const before = keys.map(key => ({
    key, existed: Object.hasOwn(item, key), value: Array.isArray(item[key]) ? [...item[key]] : item[key]
  }));
  return () => {
    for (const field of before) {
      if (field.existed) item[field.key] = field.value;
      else delete item[field.key];
    }
  };
}

export function captureGeometry(nodes) {
  return nodes.map(node => ({
    node,
    values: geometryFields.map(key => node[key]),
    restore: captureFields(node, geometryFields)
  }));
}

export function rememberGeometry(graph, snapshots) {
  if (snapshots.some(({ node, values }) => geometryFields.some((key, index) => node[key] !== values[index]))) {
    rememberUndo(graph, () => snapshots.forEach(snapshot => snapshot.restore()));
  }
}

export function indexedItems(items, matches) {
  return items.flatMap((item, index) => matches(item) ? [{ item, index }] : []);
}

export function restoreIndexed(items, saved) {
  for (const { item, index } of saved) items.splice(index, 0, item);
}

export function rememberInsertion(graph, nodes, displaced = []) {
  const ids = new Set(nodes.map(node => node.id));
  const attached = edge => ids.has(edge.from) || ids.has(edge.to);
  rememberUndo(graph, () => {
    graph.nodes = graph.nodes.filter(node => !ids.has(node.id));
    graph.edges = graph.edges.filter(edge => !attached(edge));
    displaced.forEach(snapshot => snapshot.restore());
  });
}
