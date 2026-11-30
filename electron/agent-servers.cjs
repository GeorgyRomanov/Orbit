const { createHash, randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { extname } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { CodexError: AgentError, runWithArtifacts, structuredReply } = require('./codex.cjs');
const { runTimeoutMs } = require('../src/run-limits.js');

const serverProviders = new Map([
  ['Hermes Agent', { key:'hermes', url:'http://127.0.0.1:8642', guide:'https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server' }],
  ['OpenClaw', { key:'openclaw', url:'http://127.0.0.1:18789', guide:'https://docs.openclaw.ai/gateway/openresponses-http-api' }]
]);
const settingId = /^[A-Za-z0-9][\w./:@+-]{0,199}$/;
const imageTypes = { '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.gif':'image/gif', '.bmp':'image/bmp' };
const effortIds = new Set(['none','minimal','low','medium','high','xhigh','max','ultra']);
const done = new Set(['completed', 'failed', 'cancelled', 'interrupted']);

function serverUrl(value) {
  if (typeof value !== 'string' || value.length > 1000) return null;
  try {
    const url = new URL(value.trim());
    const local = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) return null;
    const prefix = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
    return url.origin + prefix;
  } catch { return null; }
}

async function serverRequest(config, path, { body, signal = AbortSignal.timeout(5000), headers = {} } = {}) {
  return fetch(config.url + path, {
    method:body === undefined ? 'GET' : 'POST', signal, redirect:'error',
    headers:{ ...(config.token ? { Authorization:`Bearer ${config.token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type':'application/json' }), ...headers },
    body:body === undefined ? undefined : JSON.stringify(body)
  });
}

async function checkServer(provider, config) {
  try {
    const isHermes = provider === 'Hermes Agent';
    const response = await serverRequest(config, isHermes ? '/v1/capabilities' : '/v1/models');
    if (response.status === 401 || response.status === 403) { await response.body?.cancel(); return 'needs-token'; }
    if (!response.ok) { await response.body?.cancel(); return 'unavailable'; }
    const data = await response.json();
    if (isHermes) return data.platform === 'hermes-agent' && data.features?.run_submission ? 'ready' : 'unavailable';
    return Array.isArray(data.data) && data.data.some(model => /^openclaw(?:\/|$)/.test(model.id)) ? 'ready' : 'unavailable';
  } catch { return 'unavailable'; }
}

async function serverCatalog(provider, config) {
  const isHermes = provider === 'Hermes Agent';
  const response = await serverRequest(config, isHermes ? '/api/model/options?include_unconfigured=false' : '/v1/models',
    { signal:AbortSignal.timeout(10000) });
  if (!response.ok) { await response.body?.cancel(); return []; }
  const body = await response.json();
  if (!isHermes) return (Array.isArray(body.data) ? body.data : []).flatMap(entry => {
    const id = typeof entry.id === 'string' ? /^openclaw\/([a-z0-9][\w-]*)$/i.exec(entry.id)?.[1] : undefined;
    return id && id !== 'default' ? [{ id, name:typeof entry.name === 'string' ? entry.name : id }] : [];
  });
  return (Array.isArray(body.providers) ? body.providers : []).flatMap(row => {
    const providerId = row.slug || row.id || row.provider;
    if (typeof providerId !== 'string' || !settingId.test(providerId) || !Array.isArray(row.models)) return [];
    return row.models.flatMap(entry => {
      const model = typeof entry === 'string' ? entry : entry.id || entry.model || entry.model_id;
      if (typeof model !== 'string' || !settingId.test(model)) return [];
      const name = typeof entry.name === 'string' ? entry.name : model;
      return [{ id:JSON.stringify([providerId,model]), name:`${name} · ${row.name || providerId}`.slice(0, 180) }];
    });
  });
}

function requestOptions(provider, request) {
  const settings = request.serverSettings || {};
  const session = settings.session === 'project' ? `apsis-${createHash('sha256').update(JSON.stringify([
    request.projectId, request.graphId, request.nodeId, request.agentId, request.mode
  ])).digest('hex').slice(0, 32)}` : '';
  if (provider === 'OpenClaw') {
    const agent = typeof settings.agent === 'string' && /^[a-z0-9][\w-]{0,79}$/i.test(settings.agent) ? settings.agent : '';
    return { model:agent ? `openclaw/${agent}` : 'openclaw', ...(session ? { user:session } : {}) };
  }
  let model;
  let knownProvider;
  try {
    const pair = JSON.parse(settings.model || 'null');
    if (Array.isArray(pair) && pair.length === 2 && pair.every(value => typeof value === 'string' && settingId.test(value))) {
      [knownProvider, model] = pair;
    }
  } catch { /* Let Hermes use its configured defaults. */ }
  return { ...(model ? { model, provider:knownProvider } : {}), ...(session ? { session_id:session } : {}),
    ...(effortIds.has(settings.effort) ? { model_options:{ reasoning_effort:settings.effort } } : {}) };
}

async function inputContent(provider, prompt, images) {
  const isHermes = provider === 'Hermes Agent';
  const attachments = await Promise.all(images.map(async path => {
    const media = imageTypes[extname(path).toLowerCase()];
    if (!media || (!isHermes && media === 'image/bmp')) throw new AgentError(`${provider} cannot receive this image format.`);
    const data = (await readFile(path)).toString('base64');
    return isHermes ? { type:'image_url', image_url:{ url:`data:${media};base64,${data}` } }
      : { type:'input_image', source:{ type:'base64', media_type:media, data } };
  }));
  return [{ role:'user', content:[{ type:isHermes ? 'text' : 'input_text', text:prompt }, ...attachments] }];
}

function responseError(response, provider) {
  if (response.status === 401 || response.status === 403) return new AgentError(`Check the ${provider} access token in Agents.`, 'unavailable');
  if (response.status === 404 || response.status === 405) return new AgentError(`Enable the ${provider} API in its server settings.`, 'unavailable');
  return new AgentError(`${provider} could not accept the request (HTTP ${response.status}).`);
}

async function checked(response, provider) {
  if (response.ok) return response;
  await response.body?.cancel();
  throw responseError(response, provider);
}

async function* serverEvents(response) {
  if (!response.body) return;
  let buffer = '';
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += text;
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop();
    for (const block of blocks) {
      const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') continue;
      let event;
      try { event = JSON.parse(data); } catch { continue; }
      if (event && typeof event === 'object') yield event;
    }
  }
}

function reportTool(event, report) {
  const name = event.type || event.event || '';
  if (/^tool\.(start|started)$/.test(name) || event.item?.type === 'function_call' && name === 'response.output_item.added') {
    report?.({ kind:'status', text:'Working with tools…' });
  }
}

function completedText(response) {
  if (typeof response?.output_text === 'string') return response.output_text;
  return (Array.isArray(response?.output) ? response.output : []).flatMap(item =>
    item.type === 'message' && item.role === 'assistant' && item.phase !== 'commentary' && Array.isArray(item.content)
      ? item.content.filter(part => part.type === 'output_text' && typeof part.text === 'string').map(part => part.text) : []
  ).join('\n');
}

async function runOpenClaw(config, input, options, signal, report) {
  const response = await checked(await serverRequest(config, '/v1/responses', { body:{ ...options, input, stream:true }, signal }), 'OpenClaw');
  if (response.headers.get('content-type')?.includes('application/json')) {
    const result = await response.json();
    if (result.status !== 'completed') throw new AgentError('OpenClaw did not complete the run.');
    return completedText(result);
  }
  const interim = new Map();
  const deltas = new Map();
  for await (const event of serverEvents(response)) {
    reportTool(event, report);
    if (event.type === 'response.output_item.added' && event.item?.phase === 'commentary') interim.set(event.output_index, true);
    if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
      deltas.set(event.output_index, (deltas.get(event.output_index) || '') + event.delta);
    }
    if (event.type === 'response.output_item.done' && interim.has(event.output_index)) {
      const text = deltas.get(event.output_index);
      if (text) report?.({ kind:'message', text });
    }
    if (event.type === 'response.completed') return completedText(event.response)
      || [...deltas].filter(([index]) => !interim.has(index)).map(([,text]) => text).join('\n');
    if (event.type === 'response.cancelled') throw new AgentError('Task stopped.', 'cancelled');
    if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) throw new AgentError('OpenClaw did not complete the run.');
  }
  throw new AgentError('OpenClaw disconnected before the run finished.');
}

async function hermesStatus(config, path, signal) {
  const response = await checked(await serverRequest(config, path, { signal }), 'Hermes Agent');
  return response.json();
}

async function waitHermes(config, path, timeoutSignal) {
  while (true) {
    const result = await hermesStatus(config, path, timeoutSignal);
    if (done.has(result.status)) return result;
    if (result.status === 'unknown') throw new AgentError('Hermes could not determine whether the run completed.');
    await delay(450, undefined, { signal:timeoutSignal });
  }
}

function hermesText(status, output) {
  if (status === 'completed' && typeof output === 'string') return output;
  if (status === 'cancelled') throw new AgentError('Task stopped.', 'cancelled');
  throw new AgentError('Hermes Agent did not complete the run.');
}

async function runHermes(config, input, options, signal, report) {
  signal.throwIfAborted();
  let run;
  try {
    const start = await checked(await serverRequest(config, '/v1/runs', { body:{ ...options, input },
      headers:{ 'Idempotency-Key':randomUUID() }, signal:AbortSignal.timeout(15000) }), 'Hermes Agent');
    run = await start.json();
    if (typeof run.run_id !== 'string' || !/^[\w-]{1,128}$/.test(run.run_id)) throw new AgentError('Hermes returned no run ID.');
  } catch (error) {
    if (signal.aborted) throw new AgentError('Could not confirm Hermes stopped before it returned a run ID.', 'stop-unconfirmed');
    throw error;
  }
  const path = `/v1/runs/${run.run_id}`;
  try {
    const stream = await serverRequest(config, `${path}/events`, { signal });
    if (stream.ok) {
      for await (const item of serverEvents(stream)) {
        reportTool(item, report);
        if (item.event === 'message.interim' && typeof item.text === 'string') report?.({ kind:'message', text:item.text });
        if (typeof item.event === 'string' && item.event.startsWith('run.') && done.has(item.event.slice(4))) {
          return hermesText(item.event.slice(4), item.output);
        }
      }
    } else {
      await stream.body?.cancel();
      if (stream.status !== 404) throw responseError(stream, 'Hermes Agent');
    }
    const result = await waitHermes(config, path, signal);
    return hermesText(result.status, result.output);
  } catch (error) {
    if (!signal.aborted) throw error;
    const stopSignal = AbortSignal.timeout(18000);
    try {
      const response = await checked(await serverRequest(config, `${path}/stop`, { body:{}, signal:stopSignal }), 'Hermes Agent');
      await response.body?.cancel();
      await waitHermes(config, path, stopSignal);
    } catch { throw new AgentError('Could not confirm Hermes stopped. Check its running jobs.', 'stop-unconfirmed'); }
    throw error;
  }
}

async function runServerAgent(root, request, { signal, report, config }) {
  const provider = request.provider;
  const timeout = AbortSignal.timeout(runTimeoutMs(request.timeoutMs));
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const context = request.serverSettings?.session === 'project' && request.mode === 'chat' ? { ...request, history:[] } : request;
  return runWithArtifacts(root, context, { signal, report, serverEndpoint:config.url }, async ({ prompt, images }) => {
    report?.({ kind:'status', text:`Waiting for ${provider}…` });
    const input = await inputContent(provider, prompt, images);
    let text;
    try {
      const execute = provider === 'Hermes Agent' ? runHermes : runOpenClaw;
      text = await execute(config, input, requestOptions(provider, request), active, report);
    } catch (error) {
      if (error instanceof AgentError) throw error;
      if (signal?.aborted && provider === 'OpenClaw') {
        throw new AgentError('Disconnected from OpenClaw. The server may still be running the task.', 'stop-unconfirmed');
      }
      if (signal?.aborted) throw new AgentError('Task stopped.', 'cancelled');
      if (timeout.aborted) throw new AgentError(`${provider} timed out.`);
      throw new AgentError(`Apsis could not reach ${provider}. Check the connection in Agents.`, 'unavailable');
    }
    const result = text?.trim();
    if (!result) throw new AgentError(`${provider} returned no result.`);
    return { reply:structuredReply(result) || { kind:'text', text:result } };
  });
}

module.exports = { checkServer, runServerAgent, serverCatalog, serverProviders, serverUrl };
