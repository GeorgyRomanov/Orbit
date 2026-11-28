const ATTRACT_RADIUS = 7;
const RELEASE_RADIUS = 9;
const LOCK_RADIUS = 3;
const HOLD_RADIUS = 4;
const EDGE_ANCHORS = [0, 1];

const AXES = {
  x: { size: 'width', cross: 'y', crossSize: 'height' },
  y: { size: 'height', cross: 'x', crossSize: 'width' }
};

function visible(rect, view, viewport) {
  return rect.x * view.zoom + view.x <= viewport.width
    && (rect.x + rect.width) * view.zoom + view.x >= 0
    && rect.y * view.zoom + view.y <= viewport.height
    && (rect.y + rect.height) * view.zoom + view.y >= 0;
}

function railsFor(axis, moving, target, linkedPorts) {
  const ports = axis === 'y' ? linkedPorts.get(target.id) : null;
  if (ports?.length) {
    return ports.map(port => ({
      key: port.edgeId, target, kind: 'port',
      value: target.y + port.targetOffset,
      position: target.y + port.targetOffset - port.movingOffset
    }));
  }
  const { size } = AXES[axis];
  return EDGE_ANCHORS.map(anchor => {
    const value = target[axis] + target[size] * anchor;
    return {
      key: `${axis}:${target.id}:${anchor}`, target, kind: 'edge',
      value, position: value - moving[size] * anchor
    };
  });
}

function applyAttraction(rail, raw, distanceScale, wasLocked) {
  const distance = Math.abs(rail.position - raw) * distanceScale;
  const outer = wasLocked ? RELEASE_RADIUS : ATTRACT_RADIUS;
  if (distance >= outer) return null;
  const inner = wasLocked ? HOLD_RADIUS : LOCK_RADIUS;
  const locked = distance <= inner;
  if (locked) return { ...rail, corrected: rail.position, distance, locked: true, latched: true };
  const factor = (outer - distance) / (outer - inner);
  const eased = factor * factor * (3 - 2 * factor);
  return {
    ...rail, corrected: raw + (rail.position - raw) * eased,
    distance, locked: false, latched: wasLocked
  };
}

function matchAxis(axis, moving, targets, held, zoom, linkedPorts, slowBoost) {
  const { cross, crossSize } = AXES[axis];
  const start = moving[cross];
  const end = start + moving[crossSize];
  // Widen the snap zone in screen pixels as the canvas zooms out.
  const distanceScale = zoom / ((1 + .8 * Math.max(0, 1 - zoom)) * slowBoost);
  let nearest = null;
  let nearestGap = Infinity;

  for (const target of targets) {
    const gap = Math.max(0, target[cross] - end, start - target[cross] - target[crossSize]);
    const distantBoost = 1 + .18 * Math.min(1, Math.max(0, (gap * zoom - 250) / 400));
    for (const rail of railsFor(axis, moving, target, linkedPorts)) {
      const wasLocked = Boolean(held?.latched && held.key === rail.key);
      const match = applyAttraction(rail, moving[axis], distanceScale / distantBoost, wasLocked);
      if (!match) continue;
      if (wasLocked) return match;
      const offset = Math.abs(match.position - moving[axis]);
      const nearestOffset = nearest ? Math.abs(nearest.position - moving[axis]) : Infinity;
      if (offset < nearestOffset || offset === nearestOffset && gap < nearestGap) {
        nearest = match;
        nearestGap = gap;
      }
    }
  }
  return nearest;
}

export function alignNode(moving, targets, previous, view, viewport, linkedPorts = new Map(), pointerSpeed = Infinity) {
  const candidates = targets.filter(target => visible(target, view, viewport));
  // Pointer speed is measured in screen pixels per millisecond, independently of zoom.
  const slow = Math.max(0, 1 - pointerSpeed / .45);
  const slowBoost = 1 + .25 * slow * slow;
  return {
    x: matchAxis('x', moving, candidates, previous?.x, view.zoom, linkedPorts, slowBoost),
    y: matchAxis('y', moving, candidates, previous?.y, view.zoom, linkedPorts, slowBoost)
  };
}
