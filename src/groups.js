import { outputKind, splitResult } from './artifacts.js';

export function isCanvasGroup(node) {
  return node?.type === 'group' || Boolean(node?.explicitOutput);
}

export function groupMembers(graph, id) {
  return graph.nodes.filter(node => node.groupId === id && !node.internalOutput);
}

export function groupDataMembers(graph, id) {
  return groupMembers(graph, id).filter(member => outputKind(member)
    && !['agent','subspace','input'].includes(member.type));
}

export function groupArtifact(artifacts) {
  const ready = artifacts.filter(artifact => artifact && (artifact.kind !== 'list' || artifact.items.length));
  return ready.length > 1 ? { kind:'list', items:ready.flatMap(splitResult) } : ready[0] || null;
}

export function groupSelection(graph, ids) {
  const expanded = new Set(ids);
  const groupIds = new Set(graph.nodes.filter(isCanvasGroup).map(node => node.id));
  for (const id of expanded) {
    if (groupIds.has(id)) for (const member of groupMembers(graph, id)) expanded.add(member.id);
  }
  return expanded;
}

export function packOutputCards(cards, gap = 28) {
  const placed = [];
  for (const card of cards) {
    const xs = [0, ...placed.map(item => item.x + item.width + gap)];
    const ys = [0, ...placed.map(item => item.y + item.height + gap)];
    let best;
    for (const y of ys) for (const x of xs) {
      if (placed.some(item => x < item.x + item.width + gap && item.x < x + card.width + gap
        && y < item.y + item.height + gap && item.y < y + card.height + gap)) continue;
      const width = Math.max(x + card.width, ...placed.map(item => item.x + item.width));
      const height = Math.max(y + card.height, ...placed.map(item => item.y + item.height));
      const score = Math.max(width, height) + .25 * Math.min(width, height);
      if (!best || score < best.score) best = { ...card, x, y, score };
    }
    placed.push(best);
  }
  return placed;
}
