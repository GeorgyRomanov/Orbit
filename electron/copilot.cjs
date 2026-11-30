const { execFile, spawn } = require('node:child_process');
const { stat } = require('node:fs/promises');
const { basename, delimiter, isAbsolute, join } = require('node:path');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const { CodexError: AgentError, runCli, runWithArtifacts, structuredReply } = require('./codex.cjs');
const { runTimeoutMs } = require('../src/run-limits.js');

const provider = 'GitHub Copilot';
const executeFile = promisify(execFile);
const modelId = /^[a-z0-9][\w./:-]{0,159}$/i;
const efforts = new Set(['none','minimal','low','medium','high','xhigh','max']);

function isCopilotPath(file) {
  return typeof file === 'string' && isAbsolute(file) && !/^[\\/]{2}/.test(file) && basename(file).toLowerCase() === 'copilot.exe';
}

async function findCopilot(preferred, onlyPreferred = false) {
  const local = process.env.LOCALAPPDATA;
  const directories = new Set((process.env.PATH || '').split(delimiter).filter(isAbsolute));
  if (process.env.APPDATA) directories.add(join(process.env.APPDATA, 'npm'));
  if (local) directories.add(join(local, 'Microsoft', 'WinGet', 'Links'));
  if (process.env.NPM_CONFIG_PREFIX && isAbsolute(process.env.NPM_CONFIG_PREFIX)) directories.add(process.env.NPM_CONFIG_PREFIX);
  const winPackage = `copilot-win32-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
  const candidates = onlyPreferred ? [preferred] : [preferred, process.env.APSIS_COPILOT_PATH,
    ...[...directories].flatMap(directory => [
      join(directory, 'node_modules', '@github', winPackage, 'copilot.exe'),
      join(directory, 'node_modules', '@github', 'copilot', 'node_modules', '@github', winPackage, 'copilot.exe'),
      join(directory, 'copilot.exe')
    ])];
  let found = false;
  for (const executable of new Set(candidates)) {
    if (!isCopilotPath(executable) || /[\\/]copilot-shim[\\/]/i.test(executable)) continue;
    try {
      if (!(await stat(executable)).isFile()) continue;
      found = true;
      const { stdout } = await executeFile(executable, ['--version'], { windowsHide:true, timeout:10000, maxBuffer:16384 });
      if (/^GitHub Copilot CLI\s+\d+\.\d+\.\d+/im.test(stdout)) return executable;
    } catch { /* Try the next installation. */ }
  }
  throw new AgentError(found ? 'Apsis could not start GitHub Copilot CLI.' : 'Install GitHub Copilot CLI or locate it in Apsis.',
    found ? 'unavailable' : 'missing');
}

async function copilotConnectionStatus(preferred, onlyPreferred = false) {
  try { await findCopilot(preferred, onlyPreferred); return 'ready'; }
  catch (error) { return error.code === 'missing' ? 'missing' : 'unavailable'; }
}

async function signInCopilot(cwd, preferred, signal) {
  const executable = await findCopilot(preferred);
  const { code } = await runCli(executable, ['login', '--web-flow'], { cwd, timeout:180000, signal, agentName:provider });
  return code === 0 ? 'ready' : 'unavailable';
}

function sessionCatalog(session) {
  const config = Array.isArray(session.configOptions) ? session.configOptions : [];
  const models = (Array.isArray(session.models?.availableModels) ? session.models.availableModels : []).flatMap(model =>
    typeof model.modelId === 'string' && modelId.test(model.modelId) && model._meta?.copilotEnablement !== 'disabled'
      ? [{ id:model.modelId, name:typeof model.name === 'string' ? model.name.slice(0, 120) : model.modelId }] : []);
  const reasoning = config.find(option => option.id === 'reasoning_effort');
  return { models, currentModel:session.models?.currentModelId, efforts:(reasoning?.options || []).map(option => option.value).filter(value => efforts.has(value)) };
}

async function copilotCatalog(cwd, preferred, model) {
  const executable = await findCopilot(preferred);
  const args = ['--acp', '--no-auto-update', '--disable-builtin-mcps'];
  if (typeof model === 'string' && modelId.test(model)) args.push('--model', model);
  return new Promise(resolve => {
    const child = spawn(executable, args, { cwd, windowsHide:true, stdio:['pipe', 'pipe', 'pipe'] });
    const reader = createInterface({ input:child.stdout });
    let catalog = null;
    let settled = false;
    const finish = (result = catalog) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reader.close();
      child.stdin.end();
      if (child.exitCode === null) child.kill();
      resolve(result);
    };
    const timer = setTimeout(finish, 9000);
    const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc:'2.0', id, method, params }) + '\n');
    child.on('error', () => finish());
    child.on('close', () => finish());
    child.stdin.on('error', () => finish());
    child.stderr.resume();
    reader.on('line', line => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply.id === 1) {
        if (reply.error) finish();
        else send(2, 'session/new', { cwd, mcpServers:[] });
      } else if (reply.id === 2) {
        if (reply.error) finish(/authenticat|sign.in/i.test(reply.error.message) ? { needsSignIn:true } : null);
        else if (reply.result) {
          catalog = sessionCatalog(reply.result);
          if (reply.result.sessionId) send(3, 'session/close', { sessionId:reply.result.sessionId });
          else finish();
        } else finish();
      } else if (reply.id === 3) finish();
    });
    send(1, 'initialize', { protocolVersion:1, clientCapabilities:{}, clientInfo:{ name:'apsis', title:'Apsis' } });
  });
}

async function runCopilot(root, request, { signal, report, executablePath } = {}) {
  const executable = await findCopilot(executablePath).catch(error => { throw new AgentError(error.message, 'unavailable'); });
  return runWithArtifacts(root, request, { signal, report }, async ({ workspace, output, prompt, images }) => {
    const outputRule = output.replace(/\\/g, '/');
    const args = ['--output-format', 'json', '--stream', 'on', '--no-color', '--no-auto-update', '--no-ask-user',
      '--add-dir', output, '--allow-tool', `write(${outputRule}/**)`];
    const settings = request.copilotSettings || {};
    if (typeof settings.model === 'string' && modelId.test(settings.model)) args.push('--model', settings.model);
    if (['interactive', 'plan'].includes(settings.mode)) args.push('--mode', settings.mode);
    if (efforts.has(settings.effort)) args.push('--reasoning-effort', settings.effort);
    if (settings.permissions === 'assisted') args.push('--assisted-approval');
    for (const image of images) args.push('--attachment', image);
    let pending = '';
    let problem = '';
    let resultCode;
    const reportComment = () => {
      if (pending && !structuredReply(pending)) report?.({ kind:'message', text:pending });
    };
    const run = await runCli(executable, args, { cwd:workspace, prompt, timeout:runTimeoutMs(request.timeoutMs), signal, supervised:true, agentName:provider,
      onEvent(event) {
        const detail = event.data;
        if (event.type === 'assistant.turn_start') report?.({ kind:'status', text:'Processing the request…' });
        if (event.type === 'tool.execution_start') {
          reportComment();
          pending = '';
          report?.({ kind:'status', text:'Working with tools…', stageId:detail?.toolCallId });
        }
        if (event.type === 'tool.execution_complete' && detail?.toolCallId) {
          report?.({ kind:'status-end', stageId:detail.toolCallId });
        }
        if (event.type === 'assistant.message' && !detail?.parentToolCallId && typeof detail?.content === 'string' && detail.content.trim()) {
          reportComment();
          pending = detail.content.trim();
        }
        if (event.type === 'session.error') problem = String(detail?.message || detail?.error || 'Copilot error');
        if (event.type === 'result') resultCode = event.exitCode;
      }
    });
    if (run.code !== 0 || resultCode || problem) {
      const diagnostic = `${problem} ${run.diagnostic}`;
      if (/unauthorized|authenticat|credential|logged in|sign.in|\b40[13]\b/i.test(diagnostic)) {
        throw new AgentError('Sign in to GitHub Copilot in the Agents panel and try again.', 'unavailable');
      }
      if (/\b429\b|rate.limit/i.test(diagnostic)) throw new AgentError('GitHub Copilot has temporarily rate-limited requests.');
      if (/permission|approval|trust/i.test(diagnostic)) throw new AgentError('Check GitHub Copilot permissions for this project.');
      throw new AgentError('GitHub Copilot could not complete this run. Check its model and account configuration.');
    }
    if (!pending) throw new AgentError('GitHub Copilot returned no result.');
    return { reply:structuredReply(pending) || { kind:'text', text:pending } };
  });
}

module.exports = { copilotCatalog, copilotConnectionStatus, isCopilotPath, runCopilot, signInCopilot };
