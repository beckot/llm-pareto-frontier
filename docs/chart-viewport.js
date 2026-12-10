const maxZoom = 16;
const zoomStep = 1.65;
const dragThreshold = 5;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const midpoint = ([first, second]) => ({ x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 });
const distance = (first, second) => Math.hypot(first.x - second.x, first.y - second.y);

export function createChartViewport(width, height, update) {
  let scale = 1;
  let left = 0;
  let top = 0;

  function move(factor, from, to = from) {
    const next = clamp(scale * factor, 1, maxZoom);
    const ratio = next / scale;
    const nextLeft = clamp(to.x - (from.x - left) * ratio, width * (1 - next), 0);
    const nextTop = clamp(to.y - (from.y - top) * ratio, height * (1 - next), 0);
    if (scale === next && left === nextLeft && top === nextTop) return;
    scale = next;
    left = nextLeft;
    top = nextTop;
    update();
  }

  return {
    get zoomed() { return scale > 1; },
    get atMax() { return scale >= maxZoom; },
    x: value => value * scale + left,
    y: value => value * scale + top,
    dataX: value => (value - left) / scale,
    dataY: value => (value - top) / scale,
    zoomIn: () => move(zoomStep, { x: width / 2, y: height / 2 }),
    zoomOut: () => move(1 / zoomStep, { x: width / 2, y: height / 2 }),
    reset: () => move(1 / scale, { x: width / 2, y: height / 2 }),
    pan: (from, to) => move(1, from, to),
    pinch(before, after) {
      const start = distance(...before);
      if (start > 0) move(distance(...after) / start, midpoint(before), midpoint(after));
    },
  };
}

export function enableChartGestures(target, { viewport, locate, select, hover, leave }) {
  const pointers = new Map();
  let dragged = false;

  target.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointers.size >= 2) return;
    const point = locate(event);
    if (!point) return;
    if (!pointers.size) dragged = false;
    pointers.set(event.pointerId, { start: point, last: point });
    target.setPointerCapture(event.pointerId);
    if (pointers.size === 2) {
      dragged = true;
      leave();
    }
  });

  target.addEventListener('pointermove', event => {
    const point = locate(event);
    if (!point) return;
    const pointer = pointers.get(event.pointerId);
    if (!pointer) {
      if (!pointers.size && event.pointerType === 'mouse') hover(point);
      return;
    }
    const before = Array.from(pointers.values(), value => value.last);
    const previous = pointer.last;
    pointer.last = point;
    if (pointers.size === 2) {
      viewport.pinch(before, Array.from(pointers.values(), value => value.last));
      return;
    }
    if (!dragged && distance(pointer.start, point) >= dragThreshold) {
      dragged = true;
      leave();
      viewport.pan(pointer.start, point);
    } else if (dragged) {
      viewport.pan(previous, point);
    }
  });

  function endPointer(event) {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    pointers.delete(event.pointerId);
    if (event.type !== 'pointerup' || dragged) return;
    const point = locate(event);
    if (point && distance(pointer.start, point) < dragThreshold) select(point);
  }

  target.addEventListener('pointerup', endPointer);
  target.addEventListener('pointercancel', endPointer);
  target.addEventListener('lostpointercapture', endPointer);
  target.addEventListener('pointerleave', () => {
    if (!pointers.size) leave();
  });
}

export function enableChartKeys(plot, viewport) {
  const pan = {
    ArrowLeft: { x: 40, y: 0 },
    ArrowRight: { x: -40, y: 0 },
    ArrowUp: { x: 0, y: 40 },
    ArrowDown: { x: 0, y: -40 },
  };
  plot.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') viewport.zoomIn();
    else if (event.key === '-') viewport.zoomOut();
    else if (event.key === 'Home') viewport.reset();
    else if (viewport.zoomed && Object.hasOwn(pan, event.key)) viewport.pan({ x: 0, y: 0 }, pan[event.key]);
    else return;
    event.preventDefault();
  });
}
