export class BackendNotConnectedError extends Error {
  constructor(message = 'The agent is not connected.', code = 'unavailable') {
    super(message);
    this.name = 'BackendNotConnectedError';
    this.code = code;
  }
}
export class BackendCancelledError extends Error {
  constructor(message = 'Task stopped.') { super(message); this.name = 'BackendCancelledError'; }
}

function agentRunner(provider) {
  if (provider === 'Codex') return window.desktop?.runAgent || window.desktop?.runCodex;
  if (['OpenCode', 'GitHub Copilot', 'Hermes Agent', 'OpenClaw', 'Antigravity', 'Cursor'].includes(provider)) return window.desktop?.runAgent;
}

async function invokeAgent(request, report) {
  const run = agentRunner(request.provider);
  if (!run) throw new BackendNotConnectedError();
  const response = await run(request, report);
  if (['unavailable', 'sign-in'].includes(response?.code)) throw new BackendNotConnectedError(response.message, response.code);
  if (response?.code === 'cancelled') throw new BackendCancelledError(response.message);
  if (!response?.ok) {
    const error = new Error(response?.message || `${request.provider} returned no result.`);
    error.code = response?.code;
    throw error;
  }
  return response.artifact;
}

let adapter = {
  async sendMessage({ requestId, projectId, graphId, nodeId, agentId, folder, provider = 'Codex', codexSettings, openCodeSettings, copilotSettings, serverSettings, streamSettings, imageInputMode, history, message, resolveAttachments }, report) {
    if (!agentRunner(provider)) throw new BackendNotConnectedError();
    const attachments = await resolveAttachments();
    const artifact = await invokeAgent({ requestId, projectId, graphId, nodeId, agentId, folder, history, provider, codexSettings, openCodeSettings, copilotSettings, serverSettings, streamSettings, imageInputMode, mode:'chat',
      instruction:message.text, inputs:attachments.map(artifact => ({ artifact })) }, report);
    if (artifact?.kind !== 'text') throw new Error(`${provider} returned no text reply for the chat.`);
    return { text:artifact.text, agentName:provider };
  },
  async runNode({ requestId, projectId, graphId, nodeId, agentId, provider, folder, instruction, inputs, codexSettings, openCodeSettings, copilotSettings, serverSettings, streamSettings, imageInputMode, singleResult, timeoutMs }, report) {
    const artifact = await invokeAgent({ requestId, projectId, graphId, nodeId, agentId, provider, folder, instruction, codexSettings, openCodeSettings, copilotSettings, serverSettings, streamSettings, imageInputMode, singleResult, timeoutMs,
      inputs: inputs.map(({ artifact, label }) => ({ artifact, label })) }, report);
    return { artifact };
  },
  async cancel(requestId) { return await window.desktop?.cancelCodex?.(requestId) || false; },
  async startVoiceSession() { throw new BackendNotConnectedError(); }
};

export const backend = {
  sendMessage: (payload, report) => adapter.sendMessage(payload, report),
  runNode: (payload, report) => adapter.runNode(payload, report),
  cancel: requestId => adapter.cancel?.(requestId) ?? false,
  startVoiceSession: (payload) => adapter.startVoiceSession(payload)
};

export function setBackendAdapter(next) {
  if (!next || ['sendMessage', 'runNode', 'startVoiceSession'].some(key => typeof next[key] !== 'function')) {
    throw new TypeError('Adapter must implement sendMessage, runNode and startVoiceSession');
  }
  adapter = next;
}
