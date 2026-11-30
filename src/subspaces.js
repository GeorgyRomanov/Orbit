import { outputGroupArtifact } from './artifacts.js';
import { groupArtifact, groupDataMembers } from './groups.js';

export function* graphTree(graph) {
  yield graph;
  for (const node of graph.nodes) {
    if (node.type === 'subspace' && node.space?.nodes) yield* graphTree(node.space);
  }
}

export function workflowPlan(graph, target, root = graph) {
  const parents = new Map();
  const canvases = new Map();
  for (const canvas of graphTree(root)) {
    const incoming = new Map();
    for (const edge of canvas.edges) {
      if (!incoming.has(edge.to)) incoming.set(edge.to, []);
      incoming.get(edge.to).push(edge);
    }
    canvases.set(canvas, { incoming, nodes:new Map(canvas.nodes.map(node => [node.id, node])) });
    for (const node of canvas.nodes) {
      if (node.type === 'subspace' && node.space) parents.set(node.space, { canvas, host:node });
    }
  }
  const order = [];
  const wires = new Map();
  const visiting = new Set();
  const visited = new Map();
  function trackWire(canvas, edge, owners) {
    if (!wires.has(edge)) wires.set(edge, { graph:canvas, edge, owners:new Set() });
    owners.forEach(owner => wires.get(edge).owners.add(owner));
  }
  function dependencies(canvas, edges) {
    const { nodes } = canvases.get(canvas);
    const producers = new Set();
    const unowned = new Set();
    for (const edge of edges) {
      if (!nodes.has(edge.from)) throw new Error('This workflow has a broken connection.');
      const prior = edge.fromItem == null ? visit(canvas, edge.from) : { producers:[], unowned:[] };
      const links = [{ graph:canvas, edge }, ...prior.unowned];
      if (prior.producers.length) {
        prior.producers.forEach(producer => producers.add(producer));
        for (const link of links) trackWire(link.graph, link.edge, prior.producers);
      } else {
        links.forEach(link => unowned.add(link));
      }
    }
    return { producers:[...producers], unowned:[...unowned] };
  }
  function visit(canvas, id) {
    const { incoming, nodes } = canvases.get(canvas);
    const node = nodes.get(id);
    if (!node) throw new Error('This workflow has a broken connection.');
    if (visiting.has(node)) throw new Error('Remove the connection loop before running this workflow.');
    if (visited.has(node)) return visited.get(node);
    visiting.add(node);
    let result = { producers:[], unowned:[] };
    if (node.type === 'agent' || node.type === 'subspace') {
      const inputs = dependencies(canvas, incoming.get(id) || []);
      for (const link of inputs.unowned) trackWire(link.graph, link.edge, [node]);
      for (const edge of canvas.edges) {
        if (edge.from === id && edge.toPort === 'input') trackWire(canvas, edge, [node]);
      }
      order.push({ graph:canvas, node, requires:inputs.producers });
      result.producers = [node];
    } else if (node.type === 'input') {
      const parent = parents.get(canvas);
      if (parent) result = dependencies(parent.canvas, canvases.get(parent.canvas).incoming.get(parent.host.id) || []);
    } else if (node.type === 'group') {
      const parts = groupDataMembers(canvas, id).map(member => visit(canvas, member.id));
      result = { producers:[...new Set(parts.flatMap(part => part.producers))], unowned:parts.flatMap(part => part.unowned) };
    } else if (node.type === 'result') {
      const producer = incoming.get(id)?.findLast(edge => edge.toPort === 'input');
      if (producer) result = dependencies(canvas, [producer]);
      else if (node.outputMemberKind && nodes.has(node.groupId)) result = visit(canvas, node.groupId);
    } else if (node.outputMemberKind && nodes.has(node.groupId)) result = visit(canvas, node.groupId);
    visiting.delete(node);
    visited.set(node, result);
    return result;
  }
  visit(graph, target.id);
  return { steps:order, wires:[...wires.values()], parents };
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
    const members = node.type === 'group' ? groupDataMembers(graph, id) : [];
    if (node.outputMemberKind && nodes.has(node.groupId)) visit(node.groupId);
    for (const member of members) visit(member.id);
    for (const edge of dependencies) {
      if (edge.fromItem == null) visit(edge.from);
      else if (!nodes.has(edge.from)) throw new Error('The subspace has a broken connection.');
    }
    visiting.delete(id);
    visited.add(id);
    order.push({ node, dependencies, members });
  }
  visit(output.id);
  return order;
}

export async function executeSubspace(graph, supplied, actions) {
  const values = new Map();
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const runs = new Map();
  async function execute(node, dependencies, members) {
    actions.check();
    const suppliedInputs = dependencies.flatMap(edge => {
      const source = nodes.get(edge.from);
      if (edge.fromGroup != null) {
        const items = (values.get(edge.from) || []).flatMap(({ artifact }) => artifact?.kind === 'list' ? artifact.items : artifact ? [artifact] : []);
        const artifact = outputGroupArtifact({ kind:'list', items }, edge.fromGroup);
        if (!artifact) throw new Error('The connected Output list is empty.');
        return [{ source, artifact, selection:edge.fromGroup }];
      }
      if (edge.fromItem == null) {
        const inputs = values.get(edge.from);
        if (inputs === null) throw new Error('A connected node inside the subspace has no data.');
        return (inputs || []).map(input => ({ ...input, source }));
      }
      const item = actions.read(source, graph, edge.fromItem);
      if (!item) throw new Error('A connected result item is no longer available.');
      return [{ source, artifact:item }];
    });
    if (node.type === 'output') {
      if (suppliedInputs.length !== 1) throw new Error('Output needs one artifact. Connect the final result to it.');
      return suppliedInputs[0].artifact;
    }
    if (node.type === 'input') values.set(node.id, supplied);
    else if (node.type === 'group') {
      const artifact = groupArtifact(members.flatMap(member => (values.get(member.id) || []).map(input => input.artifact)));
      values.set(node.id, artifact ? [{ artifact, bundled:true }] : null);
    }
    else if (node.type === 'subspace' || node.type === 'agent') {
      const artifact = node.type === 'subspace' ? await executeSubspace(node.space, suppliedInputs, actions)
        : await actions.run(node, suppliedInputs, graph);
      values.set(node.id, [{ artifact, generated:true }]);
      actions.produced?.(graph, node, artifact);
    }
    else if (node.type === 'result' && suppliedInputs.length && !node.explicitOutput) values.set(node.id, suppliedInputs);
    else {
      const artifact = actions.read(node, graph);
      values.set(node.id, artifact ? [{ artifact, generated:Boolean(node.explicitOutput || node.outputArtifactKind) }] : null);
    }
  }
  const plan = executionPlan(graph);
  actions.planned?.(graph, plan);
  for (const { node, dependencies, members } of plan) {
    const prerequisites = dependencies.filter(edge => edge.fromItem == null).map(edge => runs.get(edge.from));
    for (const member of members) prerequisites.push(runs.get(member.id));
    if (node.outputMemberKind) prerequisites.push(runs.get(node.groupId));
    runs.set(node.id, Promise.all(prerequisites).then(() => execute(node, dependencies, members)).finally(() => actions.settled?.(node)));
  }
  const results = await Promise.allSettled(runs.values());
  const final = results.at(-1);
  if (final.status === 'rejected') throw final.reason;
  return final.value;
}

