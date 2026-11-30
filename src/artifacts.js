export const nodeLabels = {
  prompt: 'Text',
  text: 'Text',
  comment: 'Comment',
  note: 'Note',
  reference: 'Image',
  image: 'Image',
  list: 'List',
  group: 'Group',
  audio: 'Audio',
  video: 'Video',
  subspace: 'Subspace',
  input: 'Input',
  output: 'Output',
  agent: 'Agent',
  result: 'Result',
  file: 'File',
  project: 'Project'
};

export function isImageSource(value) {
  return typeof value === 'string' && /^data:image\/(?:png|jpeg|webp|gif|bmp);base64,[A-Za-z0-9+/]/i.test(value);
}

export function normalizeArtifact(artifact) {
  if (artifact?.kind === 'text' && typeof artifact.text === 'string') {
    return { kind: 'text', text: artifact.text, ...(artifact.editable ? { editable:true } : {}) };
  }
  if (artifact?.kind === 'image' && isImageSource(artifact.image)) {
    return { kind: 'image', image: artifact.image, name: String(artifact.name || ''), ...(artifact.path ? { path:artifact.path } : {}) };
  }
  if (artifact?.kind === 'list' && Array.isArray(artifact.items)) {
    const items = artifact.items.map(item => typeof item === 'string' ? item
      : item?.kind === 'list' ? null : normalizeArtifact(item));
    if (items.every(item => item !== null)) return { kind: 'list', items };
  }
  if (['file', 'project', 'audio', 'video'].includes(artifact?.kind) && typeof artifact.path === 'string' && artifact.path) {
    const name = artifact.name || artifact.path.split(/[\\/]/).filter(Boolean).at(-1);
    return { kind: artifact.kind, path: artifact.path, name: String(name || nodeLabels[artifact.kind]) };
  }
  return null;
}

export function resultItems(node) {
  const variants = node.results;
  if (Array.isArray(variants) && (variants.length || node.type === 'list')) return variants;
  if (Array.isArray(node.images) && node.images.length > 1) return node.images;
  const list = node.artifact;
  if (list?.kind === 'list' && Array.isArray(list.items)) {
    return list.items.map(item => typeof item === 'string' ? { kind:'text', text:item } : item);
  }
  return [];
}

export function resultArtifact(node, item = null) {
  const items = resultItems(node);
  if (item !== null) return normalizeArtifact(items[item]);
  if (items.length || node.type === 'list') return normalizeArtifact({ kind:'list', items });
  return normalizeArtifact(node.artifact)
    || (isImageSource(node.image) ? { kind: 'image', image: node.image } : null)
    || (node.content != null && (node.content !== '' || node.status === 'complete') ? { kind: 'text', text: String(node.content) } : null);
}

export function splitResult(artifact) {
  return artifact.kind === 'list'
    ? artifact.items.map(item => typeof item === 'string' ? { kind:'text', text:item } : item)
    : [artifact];
}

export function edgeOutputSelection(edge) {
  return edge.fromGroup ?? edge.fromItem ?? null;
}

export function outputGroupArtifact(artifact, kind) {
  const items = artifact?.kind === 'list' ? artifact.items : artifact ? [artifact] : [];
  const matching = items.map(item => typeof item === 'string' ? { kind:'text', text:item } : item)
    .filter(item => item.kind === kind);
  return matching.length > 1 ? { kind:'list', items:matching } : matching[0] || null;
}

export function outputKind(node) {
  if (node?.type === 'result') return resultArtifact(node)?.kind || 'result';
  if (node?.type === 'subspace') return 'result';
  return { prompt: 'text', reference: 'image', agent: 'result', file: 'file', project: 'project',
    list: 'list', group: 'list', audio: 'audio', video: 'video', input: 'result' }[node?.type];
}
