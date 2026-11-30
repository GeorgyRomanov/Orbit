export const MAX_WORKSPACE_LENGTH = 50_000_000;

export function isWorkspace(value) {
  if (value?.version !== 1 || !Array.isArray(value.agents) || !Array.isArray(value.projects) || !value.projects.length) return false;
  const graphs = [...value.projects];
  while (graphs.length) {
    const graph = graphs.pop();
    if (!graph || typeof graph !== 'object' || typeof graph.id !== 'string') return false;
    if (graph.edges != null && (!Array.isArray(graph.edges) || graph.edges.some(edge => !edge || typeof edge !== 'object'))) return false;
    if (graph.nodes == null) continue;
    if (!Array.isArray(graph.nodes)) return false;
    for (const node of graph.nodes) {
      if (!node || typeof node !== 'object' || typeof node.id !== 'string') return false;
      if (node.type === 'subspace' && node.space != null) graphs.push(node.space);
    }
  }
  return true;
}
