const { execFile } = require('node:child_process');
const { stat } = require('node:fs/promises');
const { basename, delimiter, isAbsolute, join } = require('node:path');
const { promisify } = require('node:util');
const { CodexError: AgentError, runCli, runWithArtifacts, structuredReply } = require('./codex.cjs');
const { runTimeoutMs } = require('../src/run-limits.js');

const executeFile = promisify(execFile);
const executableNames = new Set(['opencode.exe', 'opencode-cli.exe']);
const modelId = /^[\w.-]+\/[^\s#\0]{1,240}$/;
const agentId = /^[A-Za-z0-9][\w.-]{0,95}$/;
const variantId = /^[\w.-]{1,64}$/;
const defaultAgents = [{ id:'build', name:'Build' }, { id:'plan', name:'Plan' }];

function isOpenCodePath(file) {
  return typeof file === 'string' && isAbsolute(file) && !/^[\\/]{2}/.test(file) && executableNames.has(basename(file).toLowerCase());
}

async function findOpenCode(preferred, onlyPreferred = false) {
  const local = process.env.LOCALAPPDATA;
  const programPaths = [local && join(local, 'Programs'), process.env.ProgramFiles].filter(Boolean);
  const directories = new Set((process.env.PATH || '').split(delimiter).filter(isAbsolute));
  if (process.env.APPDATA) directories.add(join(process.env.APPDATA, 'npm'));
  if (process.env.NPM_CONFIG_PREFIX && isAbsolute(process.env.NPM_CONFIG_PREFIX)) directories.add(process.env.NPM_CONFIG_PREFIX);
  const nativePackage = `opencode-windows-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
  const candidates = onlyPreferred ? [preferred] : [preferred, process.env.ORBIT_OPENCODE_PATH,
    ...programPaths.map(directory => join(directory, 'ai.opencode.desktop', 'resources', 'opencode-cli.exe')),
    ...[...directories].flatMap(directory => [
      join(directory, 'opencode.exe'),
      join(directory, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'),
      join(directory, 'node_modules', nativePackage, 'bin', 'opencode.exe'),
      join(directory, 'node_modules', 'opencode-ai', 'node_modules', nativePackage, 'bin', 'opencode.exe')
    ]),
    local && join(local, 'Microsoft', 'WinGet', 'Links', 'opencode.exe')];
  let found = false;
  for (const executable of new Set(candidates)) {
    if (!isOpenCodePath(executable)) continue;
    try {
      if (!(await stat(executable)).isFile()) continue;
      found = true;
      const { stdout } = await executeFile(executable, ['--version'], { windowsHide:true, timeout:4000, maxBuffer:4096 });
      const version = /^(?:opencode\s+)?v?(\d+)\.\d+\.\d+(?:[-+][\w.-]+)?$/im.exec(stdout.trim());
      if (version && Number(version[1]) >= 1) return { executable, major:Number(version[1]) };
    } catch { /* Continue to the next installation. */ }
  }
  throw new AgentError(found ? 'Apsis could not start the OpenCode CLI.' : 'Install OpenCode or locate its CLI in Apsis.', found ? 'unavailable' : 'missing');
}

async function openCodeConnectionStatus(preferred, onlyPreferred = false) {
  try { await findOpenCode(preferred, onlyPreferred); return 'ready'; }
  catch (error) { return error.code === 'missing' ? 'missing' : 'unavailable'; }
}

async function openCodeCatalog(cwd, preferred) {
  const { executable, major } = await findOpenCode(preferred);
  const prefix = major >= 2 ? ['--standalone'] : [];
  const read = (...args) => executeFile(executable, [...prefix, ...args], {
    cwd, windowsHide:true, timeout:12000, maxBuffer:4 * 1024 * 1024
  }).then(result => result.stdout, () => '');
  const [metadata, modes] = major >= 2
    ? await Promise.all([read('api', 'GET', '/api/model'), read('debug', 'agents')]) : ['', ''];
  let primary = [];
  try {
    primary = JSON.parse(modes).filter(agent => !agent.hidden && agent.mode !== 'subagent' && agentId.test(agent.id))
      .map(agent => ({ id:agent.id, name:typeof agent.name === 'string' ? agent.name.slice(0, 96) : agent.id }));
  } catch { /* Build and Plan are available without the metadata command. */ }
  let models = [];
  try {
    models = JSON.parse(metadata).data.filter(model => model.enabled !== false).flatMap(model => {
      const modelName = model.modelID || model.id;
      if (typeof model.providerID !== 'string' || typeof modelName !== 'string') return [];
      const id = `${model.providerID}/${modelName}`;
      if (!modelId.test(id)) return [];
      const variants = (Array.isArray(model.variants) ? model.variants : []).map(variant => variant.id).filter(id => variantId.test(id));
      return [{ id, name:typeof model.name === 'string' ? `${model.name} · ${model.providerID}` : id, variants }];
    });
  } catch { /* The plain model list is also supported by older CLIs. */ }
  if (!models.length) {
    const modelList = await read('models');
    const ids = [...new Set(modelList.split(/\r?\n/).map(line => line.trim()).filter(id => modelId.test(id)))];
    models = ids.map(id => ({ id, name:id, variants:[] }));
  }
  return { models, agents:primary.length ? primary : defaultAgents };
}

async function runOpenCode(root, request, { signal, report, executablePath } = {}) {
  if (request?.provider !== 'OpenCode') throw new AgentError('This agent is not connected yet.', 'unavailable');
  const { executable, major } = await findOpenCode(executablePath).catch(error => {
    throw new AgentError(error.message, 'unavailable');
  });
  return runWithArtifacts(root, request, { signal, report }, async ({ workspace, prompt, images }) => {
    const args = major >= 2 ? ['--standalone', 'run', '--archived'] : ['run'];
    args.push('--format', 'json', '--title', 'Apsis');
    const settings = request.openCodeSettings || {};
    if (typeof settings.agent === 'string' && agentId.test(settings.agent)) args.push('--agent', settings.agent);
    if (typeof settings.model === 'string' && modelId.test(settings.model)) {
      const variant = typeof settings.variant === 'string' && variantId.test(settings.variant) ? settings.variant : '';
      args.push('--model', major >= 2 && variant ? `${settings.model}#${variant}` : settings.model);
      if (major < 2 && variant) args.push('--variant', variant);
    }
    for (const image of images) args.push('--file', image);
    let pending = '';
    let problem = '';
    const reportComment = () => {
      if (pending && !structuredReply(pending)) report?.({ kind:'message', text:pending });
    };
    const run = await runCli(executable, args, { cwd:workspace, prompt, timeout:runTimeoutMs(request.timeoutMs), signal, supervised:true, agentName:'OpenCode', onEvent(event) {
      if (event.type === 'step_start') report?.({ kind:'status', text:'Processing the request…' });
      if (event.type === 'tool_use') {
        reportComment();
        pending = '';
        report?.({ kind:'status', text:'Working with tools…' });
      }
      if (event.type === 'text' && typeof event.part?.text === 'string') {
        reportComment();
        pending = event.part.text.trim();
      }
      if (event.type === 'error') {
        const error = event.error;
        problem = `${error?.name || ''} ${error?.data?.message || error?.message || ''}`.trim() || 'OpenCode error';
      }
    } });
    if (run.code !== 0 || problem) {
      const diagnostic = `${problem} ${run.diagnostic}`;
      if (/credential|api key|unauthorized|provider.*not found|model.*not found|\b401\b/i.test(diagnostic)) {
        throw new AgentError('Connect a provider and select a model in OpenCode, then try again.', 'unavailable');
      }
      if (/\b429\b|rate.limit/i.test(diagnostic)) throw new AgentError('OpenCode has temporarily rate-limited requests.');
      if (/permission|approval/i.test(diagnostic)) throw new AgentError('Check the permission rules in OpenCode for this task.');
      throw new AgentError('OpenCode could not complete this run. Check the selected model and project configuration.');
    }
    if (!pending) throw new AgentError('OpenCode returned no result.');
    return { reply:structuredReply(pending) || { kind:'text', text:pending } };
  });
}

module.exports = { isOpenCodePath, openCodeCatalog, openCodeConnectionStatus, runOpenCode };
