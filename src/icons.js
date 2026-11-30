const vectors = new Set([
  'agent-in', 'agent-out', 'download', 'file', 'file-preview', 'folder',
  'headphones', 'image', 'mic', 'send', 'sparkle', 'text', 'text-port', 'workflow'
]);

const providerMarks = new Map([
  ['codex', 'codex.png'],
  ['opencode', 'opencode.svg'],
  ['copilot', 'copilot.png'],
  ['cursor', 'cursor.png'],
  ['hermes', 'hermes.png'],
  ['openclaw', 'openclaw.png'],
  ['antigravity', 'antigravity.svg'],
  ['claude-code', 'claude-code.png']
]);

const orbitGlyphs = {
  sidebar: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14"/>',
  'chat-sidebar': '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M15 5v14"/>',
  dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  'grid-dots': '<path d="M5 5h.1m6.9 0h.1m6.9 0h.1M5 12h.1m6.9 0h.1m6.9 0h.1M5 19h.1m6.9 0h.1m6.9 0h.1" stroke-width="2.8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1" fill="currentColor" stroke="none"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  'connect-arrow': '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  'folder-outline': '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  'folder-add': '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10v7m-3.5-3.5h7"/>',
  share: '<path d="M12 15V3m-4 4 4-4 4 4M8 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-3"/>',
  resize: '<path d="M20 6c0 8-6 14-14 14"/>',
  settings: '<path d="M10.8 2.7h2.4l.7 2.3c.5.2 1 .4 1.4.8l2.2-1 1.7 1.7-1 2.2c.3.4.6.9.8 1.4l2.3.7v2.4l-2.3.7c-.2.5-.5 1-.8 1.4l1 2.2-1.7 1.7-2.2-1c-.4.3-.9.6-1.4.8l-.7 2.3h-2.4l-.7-2.3c-.5-.2-1-.5-1.4-.8l-2.2 1-1.7-1.7 1-2.2c-.3-.4-.6-.9-.8-1.4L2.7 13v-2.4L5 9.9c.2-.5.5-1 .8-1.4l-1-2.2 1.7-1.7 2.2 1c.4-.3.9-.6 1.4-.8z"/><circle cx="12" cy="12" r="3"/>',
  scan: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  message: '<path d="M20 11.5a8 8 0 0 1-8 8 8.5 8.5 0 0 1-3-.6L4 20l1.3-4.4A8 8 0 1 1 20 11.5z"/>',
  'comment-pointer': '<path d="M4 20 21 13 13 11 10 3Z" fill="currentColor" stroke-width="1.4"/>',
  'chat-agent': '<path d="m12 2 1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9zM19 17l.7 2.3L22 20l-2.3.7L19 23l-.7-2.3L16 20l2.3-.7z"/>',
  'chat-file': '<path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M13 2v7h7"/>',
  'node-text': '<path d="M5 6h14M12 6v13m-4 0h8M5 6v2m14-2v2"/>',
  'node-image': '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8" cy="9" r="1.25"/><path d="m3.5 17 4-4 3 2.5 4.5-5 5.5 5.5"/>',
  'node-list': '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  'node-audio': '<path d="M3 11v2m4-7v12m5-15v18m5-15v12m4-7v2"/>',
  'node-video': '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m10 8 6 4-6 4z"/>',
  'node-space': '<rect x="3" y="3" width="18" height="18" rx="3"/><rect x="9" y="9" width="8" height="8" rx="1.5"/>',
  'node-group': '<rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="3 3"/><rect x="8" y="8" width="8" height="8" rx="1.5"/>',
  'node-input': '<path d="M3 12h13m-5-5 5 5-5 5M21 5v14"/>',
  'node-output': '<path d="M8 12h13m-5-5 5 5-5 5M3 5v14"/>',
  play: '<path d="m8 5 12 7-12 7z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M9 6v12m6-12v12" stroke-width="3"/>',
  volume: '<path d="M3 9v6h4l5 4V5L7 9zM16 9a4 4 0 0 1 0 6m2.5-8.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M3 9v6h4l5 4V5L7 9zM16 9l5 6m0-6-5 6"/>',
  'fullscreen-exit': '<path d="M9 4v5H4m11-5v5h5M4 15h5v5m11-5h-5v5"/>',
  paperclip: '<path d="m8 12.5 6.3-6.3a3.5 3.5 0 1 1 5 5l-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l8.2-8.2"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>'
};

export function icon(name) {
  const providerMark = providerMarks.get(name);
  if (providerMark) {
    return `<img class="design-icon provider-mark" data-glyph="${name}" src="./assets/icons/providers/${providerMark}" alt="" aria-hidden="true" draggable="false">`;
  }
  if (vectors.has(name)) {
    return `<span class="design-icon icon-mask" data-glyph="${name}" aria-hidden="true" style="--orbit-icon:url('./assets/icons/${name}.svg')"></span>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${orbitGlyphs[name] || orbitGlyphs.info}</svg>`;
}
