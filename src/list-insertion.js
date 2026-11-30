const itemsPerRow = 3;
const shiftId = 'orbit-list-insertion';

function rowAt(rows, y) {
  const distance = row => {
    const { top, bottom } = row.getBoundingClientRect();
    return Math.max(top - y, y - bottom, 0);
  };
  return rows.reduce((nearest, row) => distance(row) < distance(nearest) ? row : nearest);
}

function thumbnailBounds(item, bounds) {
  Object.assign(item.style, {
    width:`${bounds.width}px`, height:`${bounds.height}px`,
    transform:`translate(${bounds.left}px, ${bounds.top}px)`
  });
}

export function createListInsertion(grid, source, getZoom, redraw) {
  const entries = [...grid.querySelectorAll('.result-entry[data-result-item]')];
  const sourceCard = source.querySelector('.image-card, .video-card');
  const media = sourceCard.querySelector('img, video');
  const width = media.naturalWidth || media.videoWidth;
  const height = media.naturalHeight || media.videoHeight;
  const ratio = width && height ? width / height : 16 / 9;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const style = getComputedStyle(grid);
  const motion = { duration:parseFloat(style.getPropertyValue('--list-motion')),
    easing:style.getPropertyValue('--canvas-easing').trim() };
  const landingMotion = { ...motion, duration:Math.round(motion.duration * .85) };
  const slot = document.createElement('div');
  slot.className = `result-entry visual-result list-insertion-slot${ratio < 1 ? ' portrait-result' : ''}`;
  slot.style.setProperty('--tile-ratio', ratio);
  slot.setAttribute('aria-hidden', 'true');
  const thumbnail = document.createElement('div');
  thumbnail.className = 'list-insertion-thumbnail';
  thumbnail.setAttribute('aria-hidden', 'true');
  if (media instanceof HTMLImageElement) thumbnail.append(media.cloneNode(false));
  else {
    const frame = document.createElement('canvas');
    frame.width = Math.max(1, Math.round(Math.min(320, 254 * ratio, width || 320)));
    frame.height = Math.max(1, Math.round(frame.width / ratio));
    if (media.readyState >= 2) frame.getContext('2d').drawImage(media, 0, 0, frame.width, frame.height);
    thumbnail.append(frame);
  }
  const first = sourceCard.getBoundingClientRect();
  if (reducedMotion) thumbnail.style.transition = 'none';
  thumbnailBounds(thumbnail, first);
  document.body.append(thumbnail);
  thumbnail.getBoundingClientRect();
  source.classList.add('list-insertion-source');
  const animations = new Map();
  let current = null;
  let frameId = 0;
  const rowsInGrid = () => [...grid.querySelectorAll(':scope > .result-row')];
  const listIndex = () => current === null ? null : current < entries.length
    ? Number(entries[current].dataset.resultItem)
    : Number(entries.at(-1).dataset.resultItem) + 1;

  function followWires() {
    redraw();
    if (animations.size) frameId = requestAnimationFrame(followWires);
    else frameId = 0;
  }

  function animateEntries(positions, timing) {
    const zoom = getZoom();
    for (const [entry, before] of positions) {
      if (!entry) continue;
      const after = entry.getBoundingClientRect();
      const x = (before.left - after.left) / zoom, y = (before.top - after.top) / zoom;
      if (Math.hypot(x, y) < .5) continue;
      const animation = entry.animate([{translate:`${x}px ${y}px`}, {translate:'0px 0px'}], timing);
      animation.id = shiftId;
      animations.set(entry, animation);
      const clear = () => {
        if (animations.get(entry) === animation) animations.delete(entry);
      };
      animation.finished.then(clear, clear);
    }
  }

  function place(index) {
    const before = new Map(entries.map(entry => [entry, entry.getBoundingClientRect()]));
    for (const entry of entries) {
      for (const animation of entry.getAnimations()) if (animation.id === shiftId) animation.cancel();
    }
    animations.clear();
    const order = [...entries];
    if (index !== null) order.splice(index, 0, slot);
    else slot.remove();
    const rowCount = Math.ceil(order.length / itemsPerRow);
    const rows = rowsInGrid();
    while (rows.length < rowCount) {
      const row = document.createElement('div');
      row.className = 'result-row';
      grid.append(row);
      rows.push(row);
    }
    for (const [position, entry] of order.entries()) {
      const row = rows[Math.floor(position / itemsPerRow)];
      const next = row.children[position % itemsPerRow] || null;
      if (entry === next) continue;
      if (entry.isConnected && row.moveBefore) row.moveBefore(entry, next);
      else row.insertBefore(entry, next);
    }
    for (const row of rows.slice(rowCount)) row.remove();
    if (!reducedMotion) animateEntries(before, motion);
    if (!frameId) followWires();
    if (index !== null) {
      const { left, top, width, height } = slot.getBoundingClientRect();
      const inset = reducedMotion ? 0 : Math.min(6 * getZoom(), width * .03, height * .03);
      thumbnailBounds(thumbnail, { left:left + inset, top:top + inset, width:width - 2 * inset, height:height - 2 * inset });
    }
  }

  return {
    get index() { return listIndex(); },
    update(x, y) {
      const row = rowAt(rowsInGrid(), y);
      const rowEntries = [...row.children];
      if (slot.parentElement === row) {
        const gap = slot.getBoundingClientRect();
        if (x >= gap.left && x <= gap.right && y >= gap.top && y <= gap.bottom) return;
      }
      const underPointer = rowEntries.find(entry => {
        const { left, width } = (entry.querySelector('.result-tile') || entry).getBoundingClientRect();
        return x < left + width / 2;
      });
      const last = rowEntries.at(-1);
      const index = underPointer === slot || (!underPointer && last === slot) ? current
        : underPointer ? entries.indexOf(underPointer) : entries.indexOf(last) + 1;
      if (index === current) return;
      current = index;
      place(index);
    },
    settle(render) {
      const index = listIndex();
      const from = thumbnail.getBoundingClientRect();
      const opacity = getComputedStyle(thumbnail).opacity;
      const before = grid.isConnected ? entries.map(entry => entry.getBoundingClientRect()) : [];
      const next = render();
      const landing = next?.querySelector(`[data-result-item="${index}"]`);
      if (reducedMotion || !landing) {
        thumbnail.remove();
        return;
      }
      landing.style.setProperty('--tile-ratio', ratio);
      landing.classList.toggle('portrait-result', ratio < 1);
      next.classList.add('list-insertion-settling');
      const tile = landing.querySelector('.result-tile');
      const to = tile.getBoundingClientRect();
      const reveal = () => {
        thumbnail.remove();
        tile.classList.remove('list-insertion-landing');
        next.classList.remove('list-insertion-settling');
        if (next.isConnected) redraw();
      };
      if (!from.width || !to.width || !to.height) { reveal(); return; }
      animations.clear();
      const all = [...next.querySelectorAll('.result-entry[data-result-item]')];
      animateEntries(before.map((bounds, index) => [all[index < current ? index : index + 1], bounds]), landingMotion);
      if (!frameId) followWires();
      thumbnail.removeAttribute('style');
      tile.classList.add('list-insertion-landing');
      tile.append(thumbnail);
      const zoom = getZoom();
      const x = (from.left - to.left) / zoom, y = (from.top - to.top) / zoom;
      const animation = thumbnail.animate([
        { opacity, transform:`translate(${x}px, ${y}px) scale(${from.width / to.width}, ${from.height / to.height})` },
        { opacity:1, transform:'none' }
      ], landingMotion);
      animation.finished.then(reveal, reveal);
    },
    close() {
      thumbnail.remove();
      source.classList.remove('list-insertion-source');
      if (grid.isConnected) place(null);
      else if (frameId) cancelAnimationFrame(frameId);
    }
  };
}
