const { execFile, spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { constants } = require('node:fs');
const { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rmdir, stat, unlink, writeFile } = require('node:fs/promises');
const { homedir } = require('node:os');
const { basename, delimiter, extname, isAbsolute, join, relative, resolve, sep } = require('node:path');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const { app, nativeImage } = require('electron');
const { mediaType } = require('./media.cjs');
const { version } = require('../package.json');
const { runTimeoutMs } = require('../src/run-limits.js');
const inputRoutes = import('../src/agent-inputs.js');

const imageTypes = { png: 'png', jpeg: 'jpg', webp: 'webp', gif: 'gif', bmp: 'bmp' };
const outputTypes = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp', '.gif': 'gif', '.bmp': 'bmp' };
const fileKinds = ['image', 'file', 'project', 'audio', 'video'];
const maxImageBytes = 15 * 1024 * 1024;
const sessions = new Set();
const supervisedProcesses = new WeakSet();
const reasoningEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const codexModelId = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const windowsFailFast = 0xc0000409;
const schema = {
  type: 'object', additionalProperties: false, required: ['kind', 'text', 'path', 'files', 'items'],
  properties: {
    kind: { type: 'string', enum: ['text', 'list', 'error', ...fileKinds] },
    text: { type: 'string' }, path: { type: 'string' },
    items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['kind', 'text', 'path'],
      properties: { kind: { type: 'string', enum: ['text', ...fileKinds] }, text: { type: 'string' }, path: { type: 'string' } } } },
    files: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['path', 'content'],
      properties: { path: { type: 'string' }, content: { type: 'string' } } } }
  }
};
const singleResultSchema = {
  ...schema,
  properties: { ...schema.properties, kind: { type:'string', enum:['text', 'error', ...fileKinds] } }
};

class CodexError extends Error {
  constructor(message, code = 'failed') {
    super(message);
    this.code = code;
  }
}

const executeFile = promisify(execFile);
const codexVersions = new Map();
let storePathLookup;

async function storeCodexPath() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return null;
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await executeFile(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation'], { windowsHide:true, timeout:3500 });
    const directory = stdout.trim();
    return directory ? join(directory, 'app', 'resources', 'codex.exe') : null;
  } catch { return null; }
}

function npmCodexPaths(directories) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const target = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const portableName = `codex-win32-${arch}`;
  return directories.flatMap(directory => {
    const scope = join(directory, 'node_modules', '@openai');
    const codex = join(scope, 'codex');
    const packages = [codex, join(scope, portableName), join(codex, 'node_modules', '@openai', portableName)];
    return packages.flatMap(root => ['bin', 'codex'].map(bin => join(root, 'vendor', target, bin, 'codex.exe')));
  });
}

async function accessibleCodex(candidate) {
  if (!localAbsolute(candidate) || extname(candidate).toLowerCase() !== '.exe') return false;
  try { return (await stat(candidate)).isFile(); }
  catch { return false; }
}

async function detectedCodexVersion(executable) {
  const metadata = await stat(executable).catch(() => null);
  if (!metadata) return null;
  const cached = codexVersions.get(executable);
  if (cached?.mtimeMs === metadata.mtimeMs) return cached.detected;
  const detected = executeFile(executable, ['--version'], { windowsHide:true, timeout:3500 })
    .then(({ stdout }) => {
      const numbers = /^codex-cli\s+(\d+)\.(\d+)\.(\d+)\b/i.exec(stdout.trim());
      return numbers ? numbers.slice(1).map(Number) : null;
    }, () => null);
  codexVersions.set(executable, { mtimeMs:metadata.mtimeMs, detected });
  return detected;
}

async function findCodex(preferred) {
  for (const candidate of new Set([preferred, process.env.ORBIT_CODEX_PATH])) {
    if (await accessibleCodex(candidate)) return candidate;
  }
  const appData = process.env.LOCALAPPDATA;
  const installed = appData && join(appData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
  const directories = (process.env.PATH || '').split(delimiter).filter(isAbsolute);
  const npmDirectories = new Set(directories);
  if (process.env.APPDATA) npmDirectories.add(join(process.env.APPDATA, 'npm'));
  if (process.env.NPM_CONFIG_PREFIX && isAbsolute(process.env.NPM_CONFIG_PREFIX)) npmDirectories.add(process.env.NPM_CONFIG_PREFIX);
  const candidates = [installed,
    ...directories.map(dir => join(dir, 'codex.exe')), ...npmCodexPaths([...npmDirectories])];
  let standalone;
  for (const candidate of new Set(candidates)) {
    if (!await accessibleCodex(candidate)) continue;
    standalone = candidate;
    break;
  }
  const store = await (storePathLookup ||= storeCodexPath().finally(() => { storePathLookup = null; }));
  if (await accessibleCodex(store)) {
    if (!standalone) return store;
    if (store.toLowerCase() !== standalone.toLowerCase()) {
      const [desktopVersion, standaloneVersion] = await Promise.all([
        detectedCodexVersion(store), detectedCodexVersion(standalone)
      ]);
      if (desktopVersion && standaloneVersion) {
        for (let i = 0; i < desktopVersion.length; i++) {
          if (desktopVersion[i] !== standaloneVersion[i]) return desktopVersion[i] > standaloneVersion[i] ? store : standalone;
        }
      }
    }
  }
  if (standalone) return standalone;
  throw new CodexError('Codex CLI was not found.', 'unavailable');
}

function spawnAgentProcess(executable, args, cwd, supervised) {
  const options = { cwd, windowsHide:true, stdio:['pipe', 'pipe', 'pipe'] };
  if (!supervised || process.platform !== 'win32') return spawn(executable, args, options);
  const host = app?.isPackaged ? join(process.resourcesPath, 'appsis-agent-host.exe')
    : join(__dirname, '..', 'out', 'agent-host', 'appsis-agent-host.exe');
  const child = spawn(host, [String(process.pid), executable, ...args], options);
  supervisedProcesses.add(child);
  return child;
}

function stopProcess(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (supervisedProcesses.has(child) || process.platform !== 'win32') { child.kill(); return; }
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
  const terminator = spawn(executable, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
  terminator.once('error', () => child.kill());
  terminator.once('close', code => { if (code !== 0) child.kill(); });
}

function checkStopped(signal) {
  if (signal?.aborted) throw new CodexError('Task stopped.', 'cancelled');
}

const toolStages = {
  command_execution: 'Running a command…', file_change: 'Working with files…',
  web_search: 'Searching for information…', mcp_tool_call: 'Using a tool…',
  image_generation: 'Generating an image…', imageGeneration: 'Generating an image…'
};

function publicUpdate(event, report) {
  if (event.type === 'turn.started') report({ kind: 'status', text: 'Processing the request…' });
  const stage = toolStages[event.item?.type];
  if (typeof stage === 'string') {
    const stageId = event.item.id || event.item.type;
    if (event.type === 'item.started') report({ kind:'status', text:stage, stageId });
    if (event.type === 'item.completed') report({ kind:'status-end', stageId });
  }
  if (event.type !== 'item.completed' || event.item?.type !== 'agent_message') return;
  const text = typeof event.item.text === 'string' ? event.item.text.trim() : '';
  if (text && !/^(?:```|\{)/.test(text)) report({ kind: 'message', text: text.slice(0, 1200) });
}

function isCompleteFinalReply(reply) {
  if (reply?.kind === 'list') return Array.isArray(reply.items);
  if (reply?.kind === 'text' || reply?.kind === 'error') return typeof reply.text === 'string';
  return fileKinds.includes(reply?.kind) && typeof reply.path === 'string' && Boolean(reply.path.trim());
}

function runCli(executable, args, { cwd, prompt = '', timeout, signal, report, onEvent, agentName = 'Codex', supervised = false, finalResultPath }) {
  return new Promise((resolveRun, reject) => {
    checkStopped(signal);
    const child = spawnAgentProcess(executable, args, cwd, supervised);
    sessions.add(child);
    let diagnostic = '';
    let threadId = '';
    let finished = false;
    let drainTimer;
    let resultCandidate;
    const finish = (error, code, reply) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(drainTimer);
      clearInterval(resultPoll);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else if (reply) resolveRun({ reply, threadId });
      else if (supervisedProcesses.has(child) && code === 125 && diagnostic.startsWith('Appsis agent host:')) {
        reject(new CodexError(diagnostic.trim()));
      }
      else resolveRun({ code, diagnostic, threadId });
    };
    const releasePipes = () => {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const stop = (error, reply) => {
      finish(error, null, reply);
      stopProcess(child);
      releasePipes();
    };
    // Codex can write its final response before the CLI exits. Give it time to
    // exit normally, then recover the response if only process shutdown stalled.
    async function finishFromFile(timeoutError) {
      let reply;
      try {
        const { size, mtimeMs } = await stat(finalResultPath);
        if (finished) return;
        if (!timeoutError) {
          const stamp = `${size}:${mtimeMs}`;
          if (resultCandidate?.stamp !== stamp) {
            resultCandidate = { stamp, seenAt:performance.now(), checked:false };
            return;
          }
          if (resultCandidate.checked || performance.now() - resultCandidate.seenAt < 1500) return;
          resultCandidate.checked = true;
        }
        if (size) reply = JSON.parse(await readFile(finalResultPath, 'utf8'));
      } catch { /* Codex may still be writing its final response. */ }
      if (finished) return;
      if (isCompleteFinalReply(reply) && child.exitCode == null && child.signalCode == null) stop(null, reply);
      else if (timeoutError) stop(timeoutError);
    }
    const abort = () => stop(new CodexError('Task stopped.', 'cancelled'));
    const timer = setTimeout(() => {
      const error = new CodexError(`${agentName} timed out.`);
      if (finalResultPath) void finishFromFile(error);
      else stop(error);
    }, timeout);
    const resultPoll = finalResultPath ? setInterval(() => { void finishFromFile(); }, 750) : undefined;
    const events = createInterface({ input: child.stdout });
    events.on('line', line => {
      if (!report && !onEvent && (threadId || !line.includes('thread.started'))) return;
      try {
        const event = JSON.parse(line);
        if (event.type === 'thread.started' && /^[0-9a-f-]{36}$/i.test(event.thread_id)) threadId = event.thread_id;
        if (!signal?.aborted) {
          if (onEvent) onEvent(event);
          else if (report) publicUpdate(event, report);
        }
      } catch { /* Ignore non-protocol output. */ }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-12000); });
    child.stdin.on('error', () => {});
    child.once('error', error => {
      if (!child.pid) sessions.delete(child);
      finish(error);
    });
    child.once('exit', code => {
      sessions.delete(child);
      if (finished) return;
      // Descendants can retain inherited pipes after the CLI itself has exited.
      drainTimer = setTimeout(() => {
        finish(null, code);
        releasePipes();
      }, 750);
    });
    child.once('close', code => {
      sessions.delete(child);
      finish(null, code);
    });
    signal?.addEventListener('abort', abort, { once:true });
    if (signal?.aborted) abort();
    else child.stdin.end(prompt, 'utf8');
  });
}

function interactivePolicy(settings) {
  if (settings?.approvalMode === 'ask') return { sandbox:'workspace-write', policy:'on-request', reviewer:'user' };
  if (settings?.approvalMode !== 'custom') return null;
  const custom = settings.customPermissions;
  return {
    sandbox: custom?.sandbox === 'read-only' ? 'read-only' : 'workspace-write',
    policy: ['on-request', 'untrusted', 'never'].includes(custom?.policy) ? custom.policy : 'on-request',
    reviewer: custom?.reviewer === 'auto_review' ? 'auto_review' : 'user'
  };
}

const approvalTitles = {
  'item/commandExecution/requestApproval': 'Run a command',
  'item/fileChange/requestApproval': 'Change files',
  'item/permissions/requestApproval': 'Grant permissions'
};

async function approvalResponse(method, params, fileChanges, approve, signal) {
  const isPermission = method === 'item/permissions/requestApproval';
  const scope = isPermission && params.permissions ? JSON.stringify(params.permissions, null, 2) : '';
  const changes = fileChanges.get(params.itemId) || [];
  const fields = [
    ['Command', params.command], ['Working folder', params.cwd], ['Files', changes.join('\n')],
    ['Requested folder', params.grantRoot], ['Network target', params.networkApprovalContext?.host],
    ['Requested permissions', scope], ['Reason', params.reason]
  ].filter(([,value]) => typeof value === 'string' && value.length > 0);
  const details = fields.map(([label, value]) => `${label}\n${value.replace(/[\u0000\u202a-\u202e\u2066-\u2069]/g, '\uFFFD')}`).join('\n\n');
  const hasScope = isPermission ? Boolean(scope)
    : method === 'item/fileChange/requestApproval' ? Boolean(params.grantRoot || changes.length)
      : params.kind !== 'writeStdin' && Boolean(params.command || params.networkApprovalContext?.host);
  const allowed = !signal.aborted && hasScope && Boolean(await approve?.({ title:approvalTitles[method], details }, signal));
  return isPermission ? { permissions:allowed ? params.permissions : {}, scope:'turn' }
    : { decision:allowed ? 'accept' : 'decline' };
}

function runInteractive(executable, { cwd, output, prompt, images, outputSchema, policy, settings, signal, report, approve, timeout }) {
  return new Promise((resolveTurn, reject) => {
    checkStopped(signal);
    const child = spawnAgentProcess(executable, ['app-server', '--listen', 'stdio://', '-c', 'windows.sandbox="unelevated"'], cwd, true);
    sessions.add(child);
    const approvalController = new AbortController();
    const fileChanges = new Map();
    const model = typeof settings?.model === 'string' && codexModelId.test(settings.model) ? settings.model : undefined;
    const effort = reasoningEfforts.includes(settings?.effort) ? settings.effort : undefined;
    let threadId;
    let lastMessage;
    let diagnostic = '';
    let finished = false;
    const send = message => { if (!finished) child.stdin.write(JSON.stringify(message) + '\n'); };
    const finish = (error, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      approvalController.abort();
      sessions.delete(child);
      stopProcess(child);
      if (error) reject(error);
      else resolveTurn(result);
    };
    const abort = () => finish(new CodexError('Task stopped.', 'cancelled'));
    const timer = setTimeout(() => finish(new CodexError(lastMessage
      ? 'Codex sent a reply but did not confirm completion.' : 'Codex timed out.')), timeout);
    signal?.addEventListener('abort', abort, { once:true });
    if (signal?.aborted) abort();
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => { diagnostic = (diagnostic + text).slice(-12000); });
    child.once('error', error => finish(error));
    child.once('close', code => {
      if (finished) return;
      if (code === 125 && diagnostic.startsWith('Appsis agent host:')) {
        finish(new CodexError(diagnostic.trim()));
        return;
      }
      try { checkExit(code || 1, diagnostic); }
      catch (error) { finish(error); }
    });

    createInterface({ input:child.stdout }).on('line', line => {
      if (finished) return;
      let message;
      try { message = JSON.parse(line); } catch { return; }
      const { id, method, params, result, error } = message;
      if (method && id != null) {
        if (!Object.hasOwn(approvalTitles, method) || params?.threadId !== threadId) {
          send({ id, error:{ code:-32601, message:'This approval request is unavailable in Apsis.' } });
          return;
        }
        report?.({ kind:'status', text:'Waiting for permission…' });
        void approvalResponse(method, params, fileChanges, policy.reviewer === 'user' ? approve : undefined, approvalController.signal)
          .catch(() => approvalResponse(method, params, fileChanges, undefined, approvalController.signal))
          .then(decision => {
            send({ id, result:decision });
            if (!finished) report?.({ kind:'status', text:'Processing the request…' });
          });
        return;
      }
      if (id != null && error) {
        finish(new CodexError(String(error.message || 'Codex could not start the run.').slice(0, 400)));
        return;
      }
      if (id === 1) {
        send({ method:'initialized' });
        send({ id:2, method:'thread/start', params:{ cwd, model, ephemeral:true, sandbox:policy.sandbox,
          approvalPolicy:policy.policy, approvalsReviewer:policy.reviewer } });
      } else if (id === 2) {
        threadId = result?.thread?.id;
        if (!threadId) { finish(new CodexError('Codex did not start a thread.')); return; }
        const sandboxPolicy = policy.sandbox === 'read-only' ? { type:'readOnly' }
          : { type:'workspaceWrite', writableRoots:[output] };
        send({ id:3, method:'turn/start', params:{ threadId, cwd, model, effort, outputSchema, sandboxPolicy,
          input:[{ type:'text', text:prompt }, ...images.map(path => ({ type:'localImage', path }))] } });
      } else if (params?.threadId === threadId && threadId) {
        if (method === 'turn/started') report?.({ kind:'status', text:'Processing the request…' });
        if (method === 'item/started' || method === 'item/completed') {
          const item = params.item;
          const type = item?.type?.replace(/[A-Z]/g, character => '_' + character.toLowerCase());
          if (method === 'item/started' && type === 'file_change') fileChanges.set(item.id, (item.changes || []).map(change => change.path).filter(Boolean));
          if (method === 'item/completed' && type === 'agent_message') lastMessage = item.text;
          if (report) publicUpdate({ type:method.replace('/', '.'), item:{ ...item, type } }, report);
        }
        if (method === 'turn/completed') {
          if (params.turn?.status !== 'completed') {
            finish(new CodexError(String(params.turn?.error?.message || 'Codex could not complete the run.').slice(0, 400)));
          } else {
            const final = params.turn.items?.findLast(item => item.type === 'agentMessage');
            finish(null, { threadId, text:final?.text || lastMessage });
          }
        }
      }
    });
    send({ id:1, method:'initialize', params:{ clientInfo:{ name:'orbit', title:'Apsis', version }, capabilities:{} } });
  });
}

async function codexConnectionStatus(cwd, preferred) {
  let executable;
  try { executable = await findCodex(preferred); }
  catch { return 'missing'; }
  try {
    const { code } = await runCli(executable, ['login', 'status'], { cwd, timeout:8000 });
    return code === 0 ? 'ready' : code === 1 ? 'sign-in' : 'unavailable';
  } catch { return 'unavailable'; }
}

async function codexAvailable(cwd, preferred) { return await codexConnectionStatus(cwd, preferred) === 'ready'; }

async function signInCodex(cwd, preferred, signal) {
  const executable = await findCodex(preferred);
  await runCli(executable, ['login'], { cwd, timeout:180000, signal });
  return codexConnectionStatus(cwd, executable);
}

async function codexModels() {
  const home = process.env.CODEX_HOME;
  const folder = home && isAbsolute(home) ? home : join(homedir(), '.codex');
  try {
    const catalog = JSON.parse(await readFile(join(folder, 'models_cache.json'), 'utf8'));
    return catalog.models.filter(model => model?.visibility === 'list' &&
      typeof model.slug === 'string' && codexModelId.test(model.slug)).map(model => ({
      id: model.slug,
      name: typeof model.display_name === 'string' ? model.display_name : model.slug,
      efforts: reasoningEfforts.filter(effort => model.supported_reasoning_levels?.some(level => level.effort === effort))
    }));
  } catch { return []; }
}

function localAbsolute(file) {
  return typeof file === 'string' && isAbsolute(file) && !/^[\\/]{2}/.test(file) && !file.includes('\0');
}

async function checkedPath(file, directory, label) {
  try {
    if (!localAbsolute(file)) throw new Error();
    const resolved = await realpath(file);
    const info = await stat(resolved);
    if (directory ? !info.isDirectory() : !info.isFile()) throw new Error();
    return resolved;
  } catch { throw new CodexError(`${label} is unavailable at the specified path.`); }
}

function inside(root, file) {
  const location = relative(root, file);
  return location !== '..' && !location.startsWith(`..${sep}`) && !isAbsolute(location);
}

async function prepareInputs(inputs, temporary, cleanup, imagesAsFiles) {
  const manifest = [];
  const images = [];
  async function prepare(artifact, acceptList) {
    if (artifact?.kind === 'text' && typeof artifact.text === 'string') {
      return { kind:'text', text:artifact.text };
    } else if (acceptList && artifact?.kind === 'list' && Array.isArray(artifact.items)) {
      const items = [];
      for (const item of artifact.items) items.push(typeof item === 'string' ? item : await prepare(item, false));
      return { kind:'list', items };
    } else if (artifact?.kind === 'image' && typeof artifact.image === 'string') {
      const match = /^data:image\/(png|jpeg|webp|gif|bmp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(artifact.image);
      if (!match) throw new CodexError('The input image is invalid.');
      const original = imagesAsFiles && artifact.path
        ? await checkedPath(artifact.path, false, 'Input image').catch(() => null) : null;
      if (original && outputTypes[extname(original).toLowerCase()]) {
        return { kind:'image', name:artifact.name || basename(original), path:original };
      }
      const bytes = Buffer.from(match[2], 'base64');
      if (bytes.length > maxImageBytes) throw new CodexError('The input image exceeds 15 MB.');
      const file = join(temporary, `image-${cleanup.length + 1}.${imageTypes[match[1].toLowerCase()]}`);
      cleanup.push(file);
      await writeFile(file, bytes);
      if (!imagesAsFiles) images.push(file);
      return { kind:'image', ...(!imagesAsFiles ? { attachment:images.length } : {}), name:String(artifact.name || basename(file)), path:file };
    } else if (['file', 'project', 'audio', 'video'].includes(artifact?.kind)) {
      const file = await checkedPath(artifact.path, artifact.kind === 'project', 'Input file or folder');
      return { kind:artifact.kind, name:String(artifact.name || basename(file)), path:file };
    } else {
      throw new CodexError('An input is empty. Add data to the node and run it again.');
    }
  }
  for (const input of inputs) {
    const artifact = await prepare(input?.artifact, true);
    const label = typeof input?.label === 'string' ? input.label.trim() : '';
    manifest.push(label ? { label, ...artifact } : artifact);
  }
  return { manifest, images };
}

function makePrompt(instruction, manifest, workspace, output, chatHistory, singleResult, provider, filesAvailable) {
  const intro = chatHistory ? `You are answering the user's latest message in the Apsis project chat. Use the previous messages for context. Return your complete answer as kind "text" with empty "path", "files", and "items".\nPrevious messages: ${JSON.stringify(chatHistory)}`
    : 'You are executing a node in Apsis. The node instruction and connected text or list inputs contain the user\'s task. Use the other inputs as explicitly supplied references. Resolve references to connected nodes by their label in the inputs. Do the task and return the actual primary result in the required JSON shape.';
  const resultCount = singleResult
    ? 'This request is one combination of connected list items. Return exactly one primary result in the format requested by the task. Use an empty "items" array.'
    : 'To return several deliverables from one run, return kind "list" with ordered items, each with "kind", "text", and "path". Put text items in their "text" field with an empty path. For file-based items use their actual kind and path with empty text. Leave the list\'s top-level "text" and "path" empty; use an empty "items" array for other kinds.';
  const imageDelivery = provider === 'Codex'
    ? 'Return the original absolute path for each built-in generated image, or "__codex_generated_image__" for a single generated image when the tool did not provide the path. Apsis will copy it automatically; do not run commands to copy built-in generated images.'
    : 'Save any generated or modified image inside the output directory and return its file name.';
  const finalFormat = provider === 'Codex' ? ''
    : '\nEnd with exactly one JSON object containing "kind", "text", "path", "files", and "items". Empty text or path fields are empty strings and unused arrays are empty. Keep any commentary before this result.';
  return `${intro}
When work takes time, send short commentary updates in the user's language at meaningful points. Report visible actions and milestones, and keep the structured final result separate.${filesAvailable ? '\nConnected local files can be passed by their supplied paths to a configured tool when the task calls for it. Use the tools and permissions available to this agent.' : ''}

Workspace: ${JSON.stringify(workspace)}
Output directory: ${JSON.stringify(output)}
Save new deliverable files and generated projects inside the output directory. When asked to change the current workspace in place, return its workspace path for a project result. Do not overwrite reference inputs unless explicitly requested.
For a text result return kind "text", put the complete text in "text" and leave "path" empty. ${resultCount} For image edits or generation produce a real image file. Use built-in image generation for generative edits when available, or local image processing for deterministic edits. ${imageDelivery} For a single image, audio, video, file, or project return the corresponding kind, its path, and empty text. Relative result paths must be relative to the output directory. If the task could not be completed, return kind "error" and a concise reason in the user's language.
If shell tools cannot run and the requested new file or project can be supplied as text files, return their full contents in "files" as relative paths and contents. Use a relative directory in "path" for a project and put each file under that directory, for example "demo/index.html". For a single file, "path" must match that file's path. Apsis will write those files into a new result directory without editing the user's workspace. For all other results leave "files" empty.${finalFormat}

Node instruction: ${JSON.stringify(instruction)}
Connected inputs: ${JSON.stringify(manifest)}`;
}

async function importGeneratedImage(threadId, responsePath, output) {
  if (!threadId) return null;
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  let directory;
  try { directory = await realpath(join(codexHome, 'generated_images', threadId)); }
  catch { return null; }
  if (responsePath === '__codex_generated_image__') {
    const candidates = (await readdir(directory, { withFileTypes: true })).filter(entry =>
      entry.isFile() && outputTypes[extname(entry.name).toLowerCase()]);
    if (candidates.length !== 1) return null;
    responsePath = join(directory, candidates[0].name);
  }
  if (!localAbsolute(responsePath) || !inside(directory, responsePath)) return null;
  const file = await checkedPath(responsePath, false, 'Codex image');
  if (!inside(directory, file) || !outputTypes[extname(file).toLowerCase()]) return null;
  const copied = join(output, basename(file));
  await copyFile(file, copied, constants.COPYFILE_EXCL);
  return copied;
}

function relativeResultPath(root, path) {
  const parts = path.split(/[\\/]/);
  const invalid = parts.some(part => !part || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part)
    || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part));
  if (invalid) throw new CodexError('Codex returned an invalid file or folder name.');
  return join(root, ...parts);
}

async function writeResultFiles(reply, output) {
  const root = await mkdtemp(join(output, 'files-'));
  const result = relativeResultPath(root, reply.path);
  let bytes = 0;
  const files = reply.files.map(entry => {
    const file = relativeResultPath(root, entry.path);
    if (reply.kind === 'file' ? relative(result, file) !== '' : !inside(result, file) || relative(result, file) === '') {
      throw new CodexError('A returned file is outside the declared result folder.');
    }
    bytes += Buffer.byteLength(entry.content, 'utf8');
    return { file, content: entry.content };
  });
  if (bytes > 15 * 1024 * 1024) throw new CodexError('The Codex response is too large to save.');
  for (const { file, content } of files) {
    await mkdir(resolve(file, '..'), { recursive: true });
    await writeFile(file, content, { encoding: 'utf8', flag: 'wx' });
  }
  return result;
}

async function resultArtifact(reply, workspace, output, allowWorkspace, threadId, provider) {
  if (reply?.kind === 'error') throw new CodexError(String(reply.text || `${provider} could not complete the task.`).slice(0, 400));
  if (reply?.kind === 'text' && typeof reply.text === 'string') return { kind: 'text', text: reply.text };
  if (reply?.kind === 'list' && Array.isArray(reply.items)) {
    const items = [];
    for (const item of reply.items) {
      if (typeof item === 'string') items.push({ kind:'text', text:item });
      else if (item?.kind === 'text' || fileKinds.includes(item?.kind)) {
        items.push(await resultArtifact(item, workspace, output, allowWorkspace, threadId, provider));
      } else throw new CodexError(`${provider} returned an unsupported item in the result list.`);
    }
    return { kind:'list', items };
  }
  if (!fileKinds.includes(reply?.kind) || typeof reply.path !== 'string' || !reply.path.trim()) {
    throw new CodexError(`${provider} did not return the expected result format.`);
  }
  let artifactPath = resolve(output, reply.path);
  if (reply.kind === 'image') artifactPath = await importGeneratedImage(threadId, reply.path, output) || artifactPath;
  if (['file', 'project'].includes(reply.kind) && Array.isArray(reply.files) && reply.files.length) {
    artifactPath = await writeResultFiles(reply, output);
  }
  const file = await checkedPath(artifactPath, reply.kind === 'project', `${provider} result`);
  const inPlace = allowWorkspace && reply.kind === 'project' && relative(workspace, file) === '';
  if (!inPlace && !inside(output, file)) throw new CodexError(`${provider} saved the result outside the output folder.`);
  const name = basename(file);
  if (reply.kind !== 'image') {
    const mediaKind = mediaType(file)?.kind;
    if (['audio', 'video'].includes(reply.kind) && mediaKind !== reply.kind) {
      throw new CodexError(`${provider} returned an unsupported media format.`);
    }
    return { kind: reply.kind === 'file' && mediaKind ? mediaKind : reply.kind, path: file, name };
  }

  const mime = outputTypes[extname(file).toLowerCase()];
  const { size } = await stat(file);
  if (!mime || size === 0) throw new CodexError(`${provider} returned an unsupported image format.`);
  if (size > 64 * 1024 * 1024) throw new CodexError('The image is too large to preview.');
  const bytes = await readFile(file);
  if (bytes.length <= maxImageBytes) return { kind: 'image', image: `data:image/${mime};base64,${bytes.toString('base64')}`, name, path:file };
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new CodexError('The image is too large to preview.');
  const { width, height } = image.getSize();
  const preview = image.resize(width > height ? { width: 1800 } : { height: 1800 });
  return { kind: 'image', image: preview.toDataURL(), name, path:file };
}

function checkExit(code, diagnostic) {
  if (code === 0) return;
  if (/unexpected argument .*--approve-for-me/i.test(diagnostic)) {
    throw new CodexError('Update Codex or turn off Approve for me to run this node.');
  }
  if (/not logged in|codex login|unauthorized|\b401\b/i.test(diagnostic)) {
    throw new CodexError('Sign in to Codex to run nodes.', 'unavailable');
  }
  if (/usage limit|rate limit|quota|\b429\b/i.test(diagnostic)) throw new CodexError('Codex has temporarily rate-limited requests.');
  if (/sandbox.*(failed|error|setup)/i.test(diagnostic)) throw new CodexError('Could not start the Codex sandbox for the working folder.');
  throw new CodexError(`Codex failed${code == null ? '' : ` (code ${code})`}.`);
}

async function runWithArtifacts(root, request, { signal, report, serverEndpoint }, execute) {
  checkStopped(signal);
  if (typeof request.projectId !== 'string' || !request.projectId || !Array.isArray(request.inputs)) {
    throw new CodexError('Could not read the node inputs.');
  }
  const instruction = typeof request.instruction === 'string' ? request.instruction.trim() : '';
  const provider = request.provider;
  const { agentCanReadLocalInputs, agentInputProblem, imageInputAsFile } = await inputRoutes;
  const imagesAsFiles = imageInputAsFile(provider, serverEndpoint, request.imageInputMode);
  for (const input of request.inputs) {
    const problem = agentInputProblem(provider, input?.artifact, serverEndpoint, request.imageInputMode);
    if (problem) throw new CodexError(problem);
  }
  const chatHistory = request.mode === 'chat' ? (Array.isArray(request.history) ? request.history : []) : null;
  if (!instruction && !request.inputs.length) throw new CodexError('Connect an input or add an instruction in node settings.');
  const declaredWorkspace = typeof request.folder === 'string' ? request.folder.trim() : '';
  const id = createHash('sha256').update(request.projectId).digest('hex').slice(0, 24);
  const fallback = join(root, 'workspaces', id);
  if (!declaredWorkspace) await mkdir(fallback, { recursive: true });
  const workspace = await checkedPath(declaredWorkspace || fallback, true, 'Project folder');
  const outputDir = join(root, 'results', randomUUID());
  const tempRoot = join(root, 'requests');
  await mkdir(tempRoot, { recursive: true });
  const temporary = await mkdtemp(join(tempRoot, 'run-'));
  const cleanup = [];
  try {
    await mkdir(outputDir, { recursive: true });
    const output = await realpath(outputDir);
    const { manifest, images } = await prepareInputs(request.inputs, temporary, cleanup, imagesAsFiles);
    checkStopped(signal);
    const singleResult = !chatHistory && request.singleResult === true;
    const outputSchema = singleResult ? singleResultSchema : schema;
    const filesAvailable = agentCanReadLocalInputs(provider, serverEndpoint) && manifest.some(input =>
      input.path || input.items?.some(item => item?.path));
    const prompt = makePrompt(instruction, manifest, workspace, output, chatHistory, singleResult, provider, filesAvailable);
    const { reply, threadId } = await execute({ workspace, output, prompt, images, temporary, cleanup, outputSchema });
    checkStopped(signal);
    if (singleResult && reply?.kind === 'list') throw new CodexError('Expected one result for this combination.');
    if (!chatHistory && (reply?.kind === 'list' || fileKinds.includes(reply?.kind))) report?.({ kind: 'status', text: 'Preparing the result for the canvas…' });
    const artifact = await resultArtifact(reply, workspace, output, Boolean(declaredWorkspace), threadId, provider);
    checkStopped(signal);
    return { artifact };
  } finally {
    await Promise.allSettled(cleanup.map(file => unlink(file)));
    await Promise.allSettled([rmdir(temporary), rmdir(outputDir)]);
  }
}

async function runCodex(root, request, { signal, report, approve, executablePath } = {}) {
  if (request?.provider !== 'Codex') throw new CodexError('This agent is not connected yet.', 'unavailable');
  return runWithArtifacts(root, request, { signal, report }, async ({ workspace, output, prompt, images, temporary, cleanup, outputSchema }) => {
    const executable = await findCodex(executablePath);
    const settings = request.codexSettings;
    const policy = interactivePolicy(settings);
    const timeout = runTimeoutMs(request.timeoutMs);
    const schemaPath = join(temporary, 'schema.json');
    const resultPath = join(temporary, 'result.json');
    cleanup.push(schemaPath, resultPath);
    let run;
    if (policy) {
      run = await runInteractive(executable, { cwd:workspace, output, prompt, images, outputSchema, policy, settings, signal, report, approve, timeout });
    } else {
      await writeFile(schemaPath, JSON.stringify(outputSchema), 'utf8');
      const approvals = settings?.approvalMode === 'auto' || settings?.approveForMe === true
        ? ['exec', '--approve-for-me']
        : ['-a', 'never', 'exec', '--sandbox', 'workspace-write'];
      const args = [...approvals, '-c', 'windows.sandbox="unelevated"',
        '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '-C', workspace, '--add-dir', output,
        '--output-schema', schemaPath, '--output-last-message', resultPath, '--json'];
      if (typeof settings?.model === 'string' && codexModelId.test(settings.model)) args.push('--model', settings.model);
      if (reasoningEfforts.includes(settings?.effort)) args.push('-c', `model_reasoning_effort="${settings.effort}"`);
      for (const image of images) args.push('--image', image);
      run = await runCli(executable, [...args, '-'], { cwd:workspace, prompt, timeout, signal, report, supervised:true,
        finalResultPath:resultPath });
      if (run.reply) return { reply:run.reply, threadId:run.threadId };
      if (process.platform === 'win32' && (run.code >>> 0) === windowsFailFast) {
        // The Windows runtime can abort in shutdown after committing the final reply.
        const reply = await readFile(resultPath, 'utf8').then(JSON.parse).catch(() => null);
        if (isCompleteFinalReply(reply)) return { reply, threadId:run.threadId };
      }
      checkExit(run.code, run.diagnostic);
    }
    checkStopped(signal);
    let reply;
    try { reply = JSON.parse(policy ? run.text : await readFile(resultPath, 'utf8')); }
    catch { throw new CodexError('Codex returned no structured result.'); }
    return { reply, threadId:run.threadId };
  });
}

function structuredReply(text) {
  const fenced = /^```(?:json)?\s*\n([\s\S]*)\n```$/i.exec(text);
  const candidate = fenced?.[1].trim() || text;
  if (!candidate.startsWith('{')) return null;
  try {
    const reply = JSON.parse(candidate);
    return typeof reply?.kind === 'string' ? reply : null;
  } catch { return null; }
}

function stopCodex() {
  for (const child of sessions) stopProcess(child);
}

module.exports = { CodexError, codexAvailable, codexConnectionStatus, codexModels, runCli, runCodex, runWithArtifacts, signInCodex, stopCodex, structuredReply };
