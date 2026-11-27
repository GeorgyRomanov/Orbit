const RADIUS = 108;
const TAU = Math.PI * 2;
export const defaultDotSettings = Object.freeze({ size:2.6, density:85, brightness:24, cursorBrightness:36, cursorSize:128,
  color:'#b1b1b7', cursorColor:'#c6d0e6' });

export function normalizeDotSettings(settings) {
  const bounded = (value, min, max, fallback) => Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  const color = (value, fallback) => typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value) ? value.toLowerCase() : fallback;
  return {
    size:bounded(settings?.size, .8, 3.6, defaultDotSettings.size),
    density:bounded(settings?.density, 50, 150, defaultDotSettings.density),
    brightness:bounded(settings?.brightness, 0, 100, defaultDotSettings.brightness),
    cursorBrightness:bounded(settings?.cursorBrightness, 0, 100, defaultDotSettings.cursorBrightness),
    cursorSize:bounded(settings?.cursorSize, 75, 200, defaultDotSettings.cursorSize),
    color:color(settings?.color, defaultDotSettings.color),
    cursorColor:color(settings?.cursorColor, defaultDotSettings.cursorColor)
  };
}

export function createDotGrid(canvas, stage, initialSettings) {
  const ctx = canvas.getContext('2d');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let width = 0;
  let height = 0;
  let view = { x: 0, y: 0, zoom: 1 };
  let trail = null;
  let target = null;
  let frame = 0;
  let visible = 0;
  let lastTime = 0;
  let settings = normalizeDotSettings(initialSettings);

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function draw(time) {
    frame = 0;
    const elapsed = Math.min(34, lastTime ? time - lastTime : 16);
    lastTime = time;
    const ease = 1 - Math.exp(-elapsed / 52);
    visible += ((target ? 1 : 0) - visible) * ease;
    if (target) {
      trail ??= { ...target };
      trail.x += (target.x - trail.x) * ease;
      trail.y += (target.y - trail.y) * ease;
    }

    ctx.clearRect(0, 0, width, height);
    const spacing = 2500 / settings.density * Math.min(1.25, Math.max(.72, view.zoom));
    const startX = (view.x % spacing + spacing) % spacing;
    const startY = (view.y % spacing + spacing) % spacing;
    const base = new Path2D();
    const near = new Path2D();
    const cursorGrowth = settings.cursorSize / 100 - 1;

    for (let y = startY - spacing; y < height + spacing; y += spacing) {
      for (let x = startX - spacing; x < width + spacing; x += spacing) {
        const dx = (trail?.x ?? x) - x;
        const dy = (trail?.y ?? y) - y;
        const distance = Math.hypot(dx, dy);
        const influence = trail && visible > .01 ? Math.max(0, 1 - distance / RADIUS) * visible : 0;
        const pull = reducedMotion.matches ? 0 : influence * influence * .48;
        const path = influence > .22 ? near : base;
        const px = x + dx * pull;
        const py = y + dy * pull;
        const size = settings.size / 2 * (1 + influence * cursorGrowth);
        path.moveTo(px + size, py);
        path.arc(px, py, size, 0, TAU);
      }
    }

    ctx.fillStyle = settings.color;
    ctx.globalAlpha = settings.brightness / 100;
    ctx.fill(base);
    ctx.fillStyle = settings.cursorColor;
    ctx.globalAlpha = settings.cursorBrightness / 100;
    ctx.fill(near);
    ctx.globalAlpha = 1;

    const moving = target && Math.hypot(target.x - trail.x, target.y - trail.y) > .35;
    if (moving || Math.abs(visible - Number(Boolean(target))) > .01) schedule();
    else {
      if (!target) trail = null;
      lastTime = 0;
    }
  }

  function resize() {
    width = stage.clientWidth;
    height = stage.clientHeight;
    const scale = devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    schedule();
  }

  new ResizeObserver(resize).observe(stage);
  reducedMotion.addEventListener('change', schedule);
  stage.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return;
    const bounds = stage.getBoundingClientRect();
    target = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    schedule();
  });
  stage.addEventListener('pointerleave', () => { target = null; schedule(); });
  window.addEventListener('blur', () => { target = null; schedule(); });
  resize();

  return {
    setView(next) {
      view = { ...next };
      schedule();
    },
    setSettings(next) {
      settings = normalizeDotSettings(next);
      schedule();
    }
  };
}
