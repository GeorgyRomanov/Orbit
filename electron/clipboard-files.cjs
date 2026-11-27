const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');

const run = promisify(execFile);
const readFileDrop = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
  [pscustomobject]@{paths=@([System.Windows.Forms.Clipboard]::GetFileDropList())} | ConvertTo-Json -Compress
}`;

async function readClipboardFilePaths() {
  if (process.platform !== 'win32') return [];
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', readFileDrop], {
    encoding:'utf8', timeout:5000, windowsHide:true
  });
  if (!stdout.trim()) return [];
  const { paths } = JSON.parse(stdout);
  return Array.isArray(paths) ? paths.filter(path => typeof path === 'string') : [];
}

module.exports = { readClipboardFilePaths };
