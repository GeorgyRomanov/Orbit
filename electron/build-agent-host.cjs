const { execFileSync } = require('node:child_process');
const { mkdirSync, statSync } = require('node:fs');
const { dirname, join } = require('node:path');

if (process.platform !== 'win32') process.exit(0);

const source = join(__dirname, 'windows-agent-host.cs');
const output = join(__dirname, '..', 'out', 'agent-host', 'appsis-agent-host.exe');
if (statSync(output, { throwIfNoEntry:false })?.mtimeMs >= statSync(source).mtimeMs) process.exit(0);

const compiler = join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
mkdirSync(dirname(output), { recursive:true });
execFileSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', `/out:${output}`, source], { stdio:'inherit', windowsHide:true });
