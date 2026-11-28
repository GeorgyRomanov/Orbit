const localAgents = new Set(['Codex', 'OpenCode', 'GitHub Copilot', 'Antigravity', 'Cursor']);
const serverAgents = new Set(['Hermes Agent', 'OpenClaw']);

function isLoopback(endpoint) {
  try {
    const { hostname } = new URL(endpoint);
    return hostname === 'localhost' || hostname === '[::1]' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(hostname);
  } catch { return false; }
}

export function agentCanReadLocalInputs(provider, endpoint) {
  return localAgents.has(provider) || serverAgents.has(provider) && isLoopback(endpoint);
}

export function imageInputAsFile(provider, endpoint, mode) {
  return provider === 'Cursor' || provider === 'Antigravity'
    || mode === 'files' && agentCanReadLocalInputs(provider, endpoint);
}

export function agentInputProblem(provider, artifact, endpoint, imageMode) {
  if (!localAgents.has(provider) && !serverAgents.has(provider)) return `${provider || 'This agent'} has no input connection. Choose an agent with a runtime.`;
  if (!artifact) return '';
  if (artifact.kind === 'list') {
    for (const item of artifact.items || []) {
      if (typeof item !== 'object' || !item) continue;
      const problem = agentInputProblem(provider, item, endpoint, imageMode);
      if (problem) return problem;
    }
    return '';
  }
  const { kind } = artifact;
  if (provider === 'OpenClaw' && kind === 'image' && /^data:image\/bmp;/i.test(artifact.image)
    && !imageInputAsFile(provider, endpoint, imageMode)) {
    return isLoopback(endpoint) ? 'Use image files in Node settings to pass a BMP to OpenClaw.' : 'This OpenClaw server cannot receive BMP images.';
  }
  if (serverAgents.has(provider) && endpoint && !isLoopback(endpoint) && ['file', 'project', 'audio', 'video'].includes(kind)) {
    return `${provider} cannot access a local ${kind} through this remote connection.`;
  }
  return '';
}
