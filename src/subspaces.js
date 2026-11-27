export function* graphTree(graph) {
  yield graph;
  for (const node of graph.nodes) {
    if (node.type === 'subspace' && node.space?.nodes) yield* graphTree(node.space);
  }
}

function executionPlan(graph) {
  const output = graph.nodes.find(node => node.type === 'output');
  if (!output) throw new Error('This subspace has no Output node.');
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const incoming = new Map();
  for (const edge of graph.edges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, []);
    incoming.get(edge.to).push(edge);
  }
  if (incoming.get(output.id)?.length !== 1) throw new Error('Connect a final node to Output inside the subspace.');
  const order = [];
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw new Error('Remove the cycle in the subspace before running it.');
    if (visited.has(id)) return;
    const node = nodes.get(id);
    if (!node) throw new Error('The subspace has a broken connection.');
    visiting.add(id);
    const dependencies = incoming.get(id) || [];
    for (const edge of dependencies) {
      if (edge.fromItem == null) visit(edge.from);
      else if (!nodes.has(edge.from)) throw new Error('The subspace has a broken connection.');
    }
    visiting.delete(id);
    visited.add(id);
    order.push({ node, dependencies });
  }
  visit(output.id);
  return order;
}

export async function executeSubspace(graph, supplied, actions) {
  const values = new Map();
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  for (const { node, dependencies } of executionPlan(graph)) {
    actions.check();
    const suppliedInputs = dependencies.flatMap(edge => {
      const source = nodes.get(edge.from);
      if (edge.fromItem == null) return (values.get(edge.from) || []).map(artifact => ({ source, artifact }));
      const item = actions.read(source, graph, edge.fromItem);
      if (!item) throw new Error('A connected result item is no longer available.');
      return [{ source, artifact:item }];
    });
    const inputs = suppliedInputs.map(input => input.artifact);
    if (node.type === 'output') {
      if (inputs.length !== 1) throw new Error('Output needs one artifact. Connect the final result to it.');
      return inputs[0];
    }
    if (node.type === 'input') values.set(node.id, supplied);
    else if (node.type === 'subspace') values.set(node.id, [await executeSubspace(node.space, inputs, actions)]);
    else if (node.type === 'agent') values.set(node.id, [await actions.run(node, inputs, graph, suppliedInputs.map(input => input.source))]);
    else if (node.type === 'result' && inputs.length) values.set(node.id, inputs);
    else {
      const artifact = actions.read(node, graph);
      if (!artifact) throw new Error('A connected node inside the subspace has no data.');
      values.set(node.id, [artifact]);
    }
  }
}
