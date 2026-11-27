export function agentNumbers(graph) {
  const agents = graph.nodes.filter(node => node.type === 'agent').map(node => node.id);
  const agentSet = new Set(agents);
  const inbound = new Map();
  for (const edge of graph.edges) {
    if (!inbound.has(edge.to)) inbound.set(edge.to, []);
    inbound.get(edge.to).push(edge.from);
  }

  const dependencies = new Map(agents.map(id => {
    const needed = new Set();
    const visited = new Set();
    const pending = [...(inbound.get(id) || [])];
    while (pending.length) {
      const from = pending.pop();
      if (visited.has(from)) continue;
      visited.add(from);
      if (agentSet.has(from)) needed.add(from);
      else pending.push(...(inbound.get(from) || []));
    }
    return [id, needed];
  }));

  const numbers = new Map();
  const remaining = new Set(agents);
  while (remaining.size) {
    const next = [...remaining].find(id => [...dependencies.get(id)].every(source => numbers.has(source))) ?? remaining.values().next().value;
    numbers.set(next, numbers.size + 1);
    remaining.delete(next);
  }
  return numbers;
}
