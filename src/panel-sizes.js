export function bindPanelSizes(shell, state, persist) {
  const widths = state.layout ||= {};
  for (const grip of shell.querySelectorAll('[data-panel-width]')) {
    const key = grip.dataset.panelWidth;
    const direction = key === 'sidebar' ? 1 : -1;
    const minimum = key === 'sidebar' ? 170 : 220;
    const variable = `--saved-${key}-width`;
    const maximum = () => Math.max(minimum, Math.min(620, Math.floor((shell.clientWidth - 320) / 2)));
    const actual = () => grip.parentElement.getBoundingClientRect().width;
    const update = width => {
      widths[key] = Math.max(minimum, Math.min(maximum(), Math.round(width)));
      shell.style.setProperty(variable, `${widths[key]}px`);
      grip.setAttribute('aria-valuenow', String(widths[key]));
    };
    if (Number.isFinite(widths[key])) shell.style.setProperty(variable, `${Math.min(620, Math.max(minimum, widths[key]))}px`);
    let drag;
    grip.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      drag = { id: event.pointerId, x: event.clientX, width: actual() };
      grip.setPointerCapture(event.pointerId);
      shell.classList.add('panel-resizing');
      event.preventDefault();
    });
    grip.addEventListener('pointermove', event => {
      if (drag?.id === event.pointerId) update(drag.width + (event.clientX - drag.x) * direction);
    });
    grip.addEventListener('lostpointercapture', () => {
      if (!drag) return;
      drag = null;
      shell.classList.remove('panel-resizing');
      persist();
    });
    grip.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      update(actual() + (event.key === 'ArrowRight' ? 1 : -1) * direction * (event.shiftKey ? 36 : 12));
      persist();
    });
  }
}
