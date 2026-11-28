const gap = 16;
const overlapTolerance = .05;

function overlap(a, b, axis, size) {
  const distance = b[axis] + b[size] / 2 - (a[axis] + a[size] / 2);
  return { depth: (a[size] + b[size]) / 2 - Math.abs(distance), direction: distance < 0 ? -1 : 1 };
}

export function separateNodes(rectangles, changedIds, groupedIds = []) {
  const boxes = rectangles.map(rect => ({ ...rect }));
  const active = new Set(changedIds);
  const group = new Set(groupedIds);
  const groupedBoxes = boxes.filter(box => group.has(box.id));
  const members = box => group.has(box.id) ? groupedBoxes : [box];
  const sameGroup = (a, b) => group.has(a.id) && group.has(b.id);
  function move(box, axis, distance) {
    for (const member of members(box)) {
      member[axis] += distance;
      active.add(member.id);
    }
  }

  const maxPasses = Math.min(80, 12 + boxes.length * 3);
  let collided = false;
  for (let pass = 0; pass < maxPasses; pass++) {
    collided = false;
    const sorted = boxes.map(box => ({ box, left:box.x })).sort((a, b) => a.left - b.left);
    for (let i = 0; i < sorted.length; i++) {
      const { box:a, left } = sorted[i];
      for (let j = i + 1; j < sorted.length; j++) {
        if (sorted[j].left >= left + a.width) break;
        const b = sorted[j].box;
        if ((!active.has(a.id) && !active.has(b.id)) || sameGroup(a, b)) continue;
        const x = overlap(a, b, 'x', 'width');
        const y = overlap(a, b, 'y', 'height');
        if (Math.min(x.depth, y.depth) <= overlapTolerance) continue;
        const horizontal = x.depth < y.depth;
        const axis = horizontal ? 'x' : 'y';
        const { depth, direction } = horizontal ? x : y;
        const distance = direction * (depth + gap) / 2;
        move(a, axis, -distance);
        move(b, axis, distance);
        collided = true;
      }
    }
    if (!collided) break;
  }

  if (collided) {
    // Resolve dense chains that are still moving without restarting the layout on the next frame.
    const placed = boxes.filter(box => !active.has(box.id));
    for (const box of [...boxes].sort((a, b) => a.y - b.y)) {
      if (!active.has(box.id) || placed.includes(box)) continue;
      const moving = members(box);
      let down = 0;
      let up = 0;
      let intersects = false;
      for (const member of moving) {
        for (const other of placed) {
          if (overlap(member, other, 'x', 'width').depth <= overlapTolerance) continue;
          intersects ||= overlap(member, other, 'y', 'height').depth > overlapTolerance;
          down = Math.max(down, other.y + other.height + gap - member.y);
          up = Math.min(up, other.y - member.height - gap - member.y);
        }
      }
      if (intersects) move(box, 'y', down < -up ? down : up);
      placed.push(...moving);
    }
  }

  return new Map(boxes.flatMap(({ id, x, y }, index) => {
    const original = rectangles[index];
    return x !== original.x || y !== original.y ? [[id, { x, y }]] : [];
  }));
}
