export class BackendNotConnectedError extends Error {
  constructor(message = 'The agent is not connected.') { super(message); this.name = 'BackendNotConnectedError'; }
}
export class BackendCancelledError extends Error {
  constructor(message = 'Task stopped.') { super(message); this.name = 'BackendCancelledError'; }
}

async function invokeCodex(request, report) {
  if (!window.desktop?.runCodex || request.provider !== 'Codex') throw new BackendNotConnectedError();
  const response = await window.desktop.runCodex(request, report);
  if (response?.code === 'unavailable') throw new BackendNotConnectedError(response.message);
  if (response?.code === 'cancelled') throw new BackendCancelledError(response.message);
  if (!response?.ok) throw new Error(response?.message || 'Codex returned no result.');
  return response.artifact;
}

let adapter = {
  async sendMessage({ requestId, projectId, graphId, folder, provider = 'Codex', codexSettings, history, message, resolveAttachments }, report) {
    if (!window.desktop?.runCodex || provider !== 'Codex') throw new BackendNotConnectedError();
    const attachments = await resolveAttachments();
    const artifact = await invokeCodex({ requestId, projectId, graphId, folder, history, provider, codexSettings, mode:'chat',
      instruction:message.text, inputs:attachments.map(artifact => ({ artifact })) }, report);
    if (artifact?.kind !== 'text') throw new Error('Codex returned no text reply for the chat.');
    return { text: artifact.text, agentName:'Codex' };
  },
  async runNode({ requestId, projectId, graphId, provider, folder, instruction, inputs, codexSettings, singleResult }, report) {
    const artifact = await invokeCodex({ requestId, projectId, graphId, provider, folder, instruction, codexSettings, singleResult,
      inputs: inputs.map(({ artifact, label }) => ({ artifact, label })) }, report);
    return { artifact };
  },
  async cancel(requestId) { return Boolean(await window.desktop?.cancelCodex?.(requestId)); },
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
