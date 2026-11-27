export function edgeAngle(path, x, y) {
  const matrix = path.getScreenCTM();
  const total = path.getTotalLength();
  if (!matrix || total <= 0) return 0;
  const pointer = new DOMPoint(x, y).matrixTransform(matrix.inverse());
  const distance = length => {
    const point = path.getPointAtLength(length);
    return (point.x - pointer.x) ** 2 + (point.y - pointer.y) ** 2;
  };
  const samples = Math.min(64, Math.max(16, Math.ceil(total * Math.hypot(matrix.a, matrix.b) / 18)));
  const step = total / samples;
  let nearest = 0;
  let best = distance(0);
  for (let index = 1; index <= samples; index++) {
    const length = index * step;
    const squared = distance(length);
    if (squared < best) { best = squared; nearest = length; }
  }
  let low = Math.max(0, nearest - step);
  let high = Math.min(total, nearest + step);
  for (let pass = 0; pass < 10; pass++) {
    const left = low + (high - low) / 3;
    const right = high - (high - low) / 3;
    if (distance(left) < distance(right)) high = right;
    else low = left;
  }
  const length = (low + high) / 2;
  const sample = Math.min(2, total / 8);
  const before = path.getPointAtLength(Math.max(0, length - sample)).matrixTransform(matrix);
  const after = path.getPointAtLength(Math.min(total, length + sample)).matrixTransform(matrix);
  return Math.atan2(after.y - before.y, after.x - before.x);
}

export function findEdgeHit(hit, x, y) {
  const direct = hit?.closest('.edge-hit');
  if (direct || !hit?.matches('.node, .node-header')) return direct;
  return document.elementsFromPoint(x, y).find(element => element.matches('.edge-hit'));
}

export function bindEdgeCursor(stage, cursor) {
  let pointer;
  let hovered;
  function hide() {
    pointer = null;
    hovered?.classList.remove('edge-under-cursor');
    hovered = null;
    cursor.hidden = true;
    stage.classList.remove('edge-cut-hover');
  }
  function update(hit, x, y) {
    const path = findEdgeHit(hit, x, y);
    if (!path || !stage.contains(path)) { hide(); return; }
    if (hovered !== path) {
      hovered?.classList.remove('edge-under-cursor');
      path.classList.add('edge-under-cursor');
      hovered = path;
    }
    const stageBounds = stage.getBoundingClientRect();
    cursor.style.left = `${x - stageBounds.left}px`;
    cursor.style.top = `${y - stageBounds.top}px`;
    cursor.style.setProperty('--edge-cut-angle', `${edgeAngle(path, x, y)}rad`);
    cursor.hidden = false;
    stage.classList.add('edge-cut-hover');
  }
  stage.addEventListener('pointermove', event => {
    if (event.buttons || event.pointerType === 'touch') { hide(); return; }
    pointer = { x: event.clientX, y: event.clientY };
    update(event.target, pointer.x, pointer.y);
  });
  for (const event of ['pointerdown','pointerleave','pointercancel']) stage.addEventListener(event, hide);
  window.addEventListener('blur', hide);
  return () => {
    if (pointer) update(document.elementFromPoint(pointer.x, pointer.y), pointer.x, pointer.y);
  };
}
