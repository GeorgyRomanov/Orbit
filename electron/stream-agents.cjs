const { execFile } = require('node:child_process');
const { mkdtemp, stat, writeFile } = require('node:fs/promises');
const { basename, delimiter, isAbsolute, join } = require('node:path');
const { promisify } = require('node:util');
const { CodexError: AgentError, runCli, runWithArtifacts, structuredReply } = require('./codex.cjs');
const { runTimeoutMs } = require('../src/run-limits.js');

const executeFile = promisify(execFile);
const streamAgents = new Map([
  ['Antigravity', { key:'antigravity', names:['agy.exe'], override:'APSIS_ANTIGRAVITY_PATH',
    guide:'https://antigravity.google/docs/getting-started?tab=cli', auth:'https://antigravity.google/docs/getting-started?tab=cli#authentication-configuration' }],
  ['Cursor', { key:'cursor', names:['cursor-agent.exe','agent.exe'], override:'APSIS_CURSOR_PATH',
    guide:'https://cursor.com/docs/cli/installation', auth:'https://cursor.com/docs/cli/headless' }]
]);
const idPattern = /^[A-Za-z0-9][\w./:+-]{0,155}$/;
const googleModes = ['plan','auto','accept-edits'];
const googleEfforts = ['low','medium','high','xhigh','max'];
const cursorModes = ['plan','ask'];

function isStreamAgentPath(provider, path) {
  return typeof path === 'string' && isAbsolute(path) && !/^[\\/]{2}/.test(path)
    && streamAgents.get(provider)?.names.includes(basename(path).toLowerCase());
}

async function findStreamAgent(provider, preferred, onlyPreferred = false) {
  const spec = streamAgents.get(provider);
  const home = process.env.USERPROFILE;
  const local = process.env.LOCALAPPDATA;
  const directories = new Set((process.env.PATH || '').split(delimiter).filter(isAbsolute));
  if (home) {
    directories.add(join(home, '.local', 'bin'));
    if (provider === 'Cursor') directories.add(join(home, '.cursor', 'bin'));
  }
  if (local) {
    if (provider === 'Antigravity') directories.add(join(local, 'agy', 'bin'));
    else directories.add(join(local, 'cursor-agent', 'bin'));
  }
  const candidates = onlyPreferred ? [preferred] : [preferred, process.env[spec.override],
    ...[...directories].flatMap(dir => spec.names.map(name => join(dir, name)))];
  let found = false;
  for (const executable of new Set(candidates)) {
    if (!isStreamAgentPath(provider, executable)) continue;
    try {
      if (!(await stat(executable)).isFile()) continue;
      found = true;
      const read = args => executeFile(executable, args, { windowsHide:true, timeout:5000, maxBuffer:131072 });
      const { stdout } = await read(['--version']);
      if (!/\d+\.\d+(?:\.\d+)?/.test(stdout)) continue;
      if (provider === 'Cursor') {
        const { stdout:help } = await read(['--help']);
        if (!/cursor/i.test(help) || !help.includes('--output-format')) continue;
      }
      return executable;
    } catch { /* Continue to the next installation. */ }
  }
  throw new AgentError(found ? `Apsis could not start ${provider} CLI.` : `Install ${provider} CLI or locate it in Agents.`,
    found ? 'unavailable' : 'missing');
}

async function streamAgentStatus(provider, preferred, onlyPreferred = false) {
  try { await findStreamAgent(provider, preferred, onlyPreferred); return 'ready'; }
  catch (error) { return error.code === 'missing' ? 'missing' : 'unavailable'; }
}

function readChoices(output) {
  const choices = new Map();
  const add = (id, name) => {
    if (typeof id === 'string' && idPattern.test(id)) choices.set(id, { id, name:typeof name === 'string' ? name.trim().slice(0,120) || id : id });
  };
  try {
    const decoded = JSON.parse(output);
    const entries = Array.isArray(decoded) ? decoded : decoded.models || decoded.agents || [];
    for (const entry of entries) add(entry.id || entry.slug || entry.name, entry.displayName || entry.label || entry.name);
  } catch {
    for (const line of output.replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/)) {
      const item = /^\s*(?:[✓*]\s*)?([a-z0-9][\w./:+-]+)(?:\s+-\s+|\s{2,}|\t)(\S[^\r\n]*)$/i.exec(line);
      if (item && !['id','slug','model','name','agent'].includes(item[1].toLowerCase())) add(item[1], item[2]);
      const slug = /^\s*(.*?)\s+[[(]([a-z0-9][\w./:+-]*-[\w./:+-]+)[)\]]\s*$/i.exec(line);
      if (slug) add(slug[2], slug[1]);
    }
  }
  return [...choices.values()];
}

const antigravityRegionError = /not currently available in your location|not available in your (?:country|region)/i;

async function antigravityAccountStatus(cwd, preferred) {
  try {
    const executable = await findStreamAgent('Antigravity', preferred);
    const { stdout } = await executeFile(executable, ['models'], { cwd, windowsHide:true, timeout:8000, maxBuffer:524288 });
    return readChoices(stdout).length ? 'signed-in' : 'unavailable';
  } catch (error) {
    const details = `${error.stderr || ''} ${error.stdout || ''}`;
    if (antigravityRegionError.test(details)) return 'region-unavailable';
    if (/sign.in|log.in|not authenticated|not logged/i.test(details)) return 'sign-in';
    return 'unavailable';
  }
}

async function openAntigravitySignIn(temporary, preferred) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return false;
  const executable = await findStreamAgent('Antigravity', preferred);
  const folder = await mkdtemp(join(temporary, 'apsis-antigravity-sign-in-'));
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = '$ErrorActionPreference = "Stop"; Start-Process -FilePath $env:APSIS_AGY_LOGIN_EXE -WorkingDirectory $env:APSIS_AGY_LOGIN_DIR -WindowStyle Normal';
  await executeFile(shell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide:true, timeout:8000,
    env:{ ...process.env, APSIS_AGY_LOGIN_EXE:executable, APSIS_AGY_LOGIN_DIR:folder }
  });
  return true;
}

async function streamAgentCatalog(provider, cwd, preferred) {
  const executable = await findStreamAgent(provider, preferred);
  const read = args => executeFile(executable, args, { cwd, windowsHide:true, timeout:8000, maxBuffer:2 * 1024 * 1024 })
    .then(result => readChoices(result.stdout), () => []);
  if (provider === 'Cursor') return { models:await read(['--list-models']) };
  const [models, agents] = await Promise.all([read(['models']), read(['agents'])]);
  return { models, agents };
}

async function runStreamAgent(root, request, { signal, report, executablePath } = {}) {
  const provider = request.provider;
  const executable = await findStreamAgent(provider, executablePath).catch(error => { throw new AgentError(error.message, 'unavailable'); });
  const isGoogle = provider === 'Antigravity';
  const settings = request.streamSettings || {};
  return runWithArtifacts(root, request, { signal, report }, async ({ workspace, prompt, temporary, cleanup }) => {
    const args = ['--output-format', 'stream-json'];
    let input = '';
    if (typeof settings.model === 'string' && idPattern.test(settings.model)) args.push('--model', settings.model);
    if ((isGoogle ? googleModes : cursorModes).includes(settings.mode)) args.push('--mode', settings.mode);
    if (isGoogle) {
      args.push('--input-format', 'stream-json');
      if (typeof settings.agent === 'string' && idPattern.test(settings.agent)) args.push('--agent', settings.agent);
      if (googleEfforts.includes(settings.effort)) args.push('--effort', settings.effort);
      if (settings.sandbox === 'enabled') args.push('--sandbox');
      input = JSON.stringify({ event:'user', message:{ content:prompt } }) + '\n';
    } else {
      args.push('--print');
      if (prompt.length <= 8000) args.push(prompt);
      else {
        const file = join(temporary, 'request.txt');
        await writeFile(file, prompt, 'utf8');
        cleanup.push(file);
        args.push(`Read the complete Apsis request at ${JSON.stringify(file)}, then perform that task and return its result.`);
      }
    }
    let result = '';
    let diagnostic = '';
    let failed = false;
    report?.({ kind:'status', text:`Waiting for ${provider}…` });
    const run = await runCli(executable, args, { cwd:workspace, prompt:input, timeout:runTimeoutMs(request.timeoutMs), signal, supervised:true, agentName:provider,
      onEvent(event) {
        const kind = event.event || event.type;
        const step = event.step_update;
        if (kind === 'init' || kind === 'system' && event.subtype === 'init') report?.({ kind:'status', text:'Processing the request…' });
        if (kind === 'tool_call' && event.subtype === 'started' || kind === 'step_update' && step?.step_type === 'tool' && step.state === 'ACTIVE') {
          report?.({ kind:'status', text:'Working with tools…' });
        }
        if (kind !== 'result') return;
        const value = isGoogle ? event.result : event;
        result = (isGoogle ? value?.response : value?.result) || '';
        failed = isGoogle ? Boolean(value?.status && value.status !== 'SUCCESS') : Boolean(value?.is_error || value?.subtype === 'error');
        diagnostic = String(value?.error || '');
      }
    });
    if (run.code !== 0 || failed) {
      const details = `${diagnostic} ${run.diagnostic}`;
      if (isGoogle && antigravityRegionError.test(details)) {
        throw new AgentError('Google Antigravity is unavailable for this account in its current region.', 'region-unavailable');
      }
      if (/unauthorized|authenticat|logged in|sign.in|\b401\b/i.test(details)) {
        throw new AgentError(`Sign in to ${provider} CLI and try again.`, isGoogle ? 'sign-in' : 'unavailable');
      }
      if (/\b429\b|rate.limit/i.test(details)) throw new AgentError(`${provider} has temporarily rate-limited requests.`);
      throw new AgentError(`${provider} could not complete this run. Check its model or CLI settings.`);
    }
    const text = typeof result === 'string' ? result.trim() : '';
    if (!text) throw new AgentError(`${provider} returned no result.`);
    return { reply:structuredReply(text) || { kind:'text', text } };
  });
}

module.exports = { antigravityAccountStatus, isStreamAgentPath, openAntigravitySignIn, runStreamAgent,
  streamAgentCatalog, streamAgents, streamAgentStatus };
