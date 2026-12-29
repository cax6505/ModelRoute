/** Falling snow on a canvas, and settled snow the pointer can brush away. */

type Point = { x: number; y: number };
type Flake = Point & {
  /** 0 is far away: small, faint and slow. 1 is close. */
  depth: number;
  phase: number;
  /** Speed on top of falling, from the pointer or a swipe. It dies down again. */
  pushX: number;
  pushY: number;
};
type Powder = Point & { speedX: number; speedY: number; size: number; life: number };

const REACH = 130;
const TOP_SPEED = 1400;
const BRUSH = 14;
const SLOPE = 44;
/** Further than anyone scrolls in a frame, so the page itself has jumped. */
const JUMP = 300;
const STEP = 8;
const REST_SECONDS = 2.5;
const REGROW_SECONDS = 9;
const MAX_POWDER = 140;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const smooth = (t: number) => t * t * (3 - 2 * t);
/** How far to move towards a target this frame, whatever the frame rate. */
const ease = (rate: number, seconds: number) => 1 - Math.exp(-rate * seconds);

/** The stretch of x covered while a move from one point to another is inside a band. */
export function crossing(from: Point, to: Point, top: number, bottom: number): [number, number] | null {
  const rise = to.y - from.y;
  let start = 0;
  let end = 1;
  if (rise === 0) {
    if (from.y < top || from.y > bottom) return null;
  } else {
    const a = (top - from.y) / rise;
    const b = (bottom - from.y) / rise;
    start = Math.max(0, Math.min(a, b));
    end = Math.min(1, Math.max(a, b));
    if (start > end) return null;
  }
  const at = (t: number) => from.x + (to.x - from.x) * t;
  return [at(start), at(end)];
}

/**
 * Clears a stretch, sloping up to the snow on both sides. 1 is full, 0 is bare.
 * Returns how much snow came off, in pixels of bare edge.
 */
export function brush(cover: Float32Array, from: number, to: number): number {
  let removed = 0;
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  for (let index = 0; index < cover.length; index++) {
    const x = index * STEP;
    const outside = Math.max(low - x, x - high, 0);
    const left = Math.min(cover[index], smooth(clamp((outside - BRUSH) / SLOPE, 0, 1)));
    removed += (cover[index] - left) * STEP;
    cover[index] = left;
  }
  return removed;
}

/** Where the snow lies, matching the shapes in globals.css. */
const EDGES = [
  { name: "snow-top", pseudo: "::before", cut: "--snow-top-cut", side: "top" },
  { name: "snow-foot", pseudo: "::after", cut: "--snow-foot-cut", side: "bottom" },
  { name: "snow-drift", pseudo: null, cut: "--snow-top-cut", side: "top" },
] as const;

type Cut = {
  element: HTMLElement;
  property: string;
  height: number;
  /** What the pointer left behind, and what is drawn while catching up with it. */
  target: Float32Array;
  shown: Float32Array;
  rest: number;
};

/** Starts the snow on a canvas. Returns a function that stops it and tidies up. */
export function startSnow(canvas: HTMLCanvasElement): () => void {
  const context = canvas.getContext("2d");
  if (!context) return () => undefined;
  const root = document.documentElement;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const sprite = document.createElement("canvas");
  const layers = EDGES.map((edge) => ({ ...edge, elements: document.getElementsByClassName(edge.name) }));

  let width = 0;
  let height = 0;
  let flakes: Flake[] = [];
  let powder: Powder[] = [];
  const cuts = new Map<string, Map<Element, Cut>>(EDGES.map((edge) => [edge.name, new Map()]));

  let pointer: Point | null = null;
  let lastPointer: Point | null = null;
  let lastOnPage: Point | null = null;
  let lastPath = location.pathname;
  const swipe = { x: 0, y: 0 };
  const wind = { x: 0, y: 0 };
  let frame = 0;
  let before = 0;

  const paintSprite = () => {
    const size = 32;
    sprite.width = sprite.height = size;
    const brushTip = sprite.getContext("2d")!;
    brushTip.fillStyle = getComputedStyle(root).getPropertyValue("--snow").trim();
    brushTip.beginPath();
    brushTip.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    brushTip.fill();
    // Soften the edge without having to take the colour apart.
    const fade = brushTip.createRadialGradient(size / 2, size / 2, size * 0.24, size / 2, size / 2, size / 2);
    fade.addColorStop(0, "#000");
    fade.addColorStop(1, "transparent");
    brushTip.globalCompositeOperation = "destination-in";
    brushTip.fillStyle = fade;
    brushTip.fillRect(0, 0, size, size);
  };

  const newFlake = (): Flake => ({
    x: Math.random() * width,
    y: Math.random() * height,
    depth: Math.random(),
    phase: Math.random() * Math.PI * 2,
    pushX: 0,
    pushY: 0,
  });

  const resetCuts = () => {
    for (const byElement of cuts.values()) {
      for (const cut of byElement.values()) cut.element.style.removeProperty(cut.property);
      byElement.clear();
    }
  };

  const resize = () => {
    // A phone's address bar changes the height all the time; only a new width moves the cards.
    if (innerWidth !== width) resetCuts();
    width = innerWidth;
    height = innerHeight;
    const scale = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    const wanted = Math.round(clamp(width / 16, 36, 110));
    flakes = Array.from({ length: wanted }, (_, index) => flakes[index] ?? newFlake());
  };

  const throwPowder = (x: number, y: number, speedX: number, speedY: number) => {
    if (powder.length >= MAX_POWDER) return;
    powder.push({
      x: x + (Math.random() - 0.5) * SLOPE,
      y: y + (Math.random() - 0.5) * 8,
      speedX: speedX * (0.25 + Math.random() * 0.35) + (Math.random() - 0.5) * 50,
      speedY: speedY * (0.2 + Math.random() * 0.3) - 30 - Math.random() * 60,
      size: 1.5 + Math.random() * 2.5,
      life: 1,
    });
  };

  /** Clears settled snow along a move, measured on the page so scrolling counts too. */
  const sweep = (from: Point, to: Point, speedX: number, speedY: number) => {
    for (const { name, elements, pseudo, cut: property, side } of layers) {
      for (const element of elements as HTMLCollectionOf<HTMLElement>) {
        const box = element.getBoundingClientRect();
        const edge = box[side] + scrollY;
        const left = box.left + scrollX;
        if (Math.max(from.y, to.y) < edge - 40 || Math.min(from.y, to.y) > edge + 40) continue;
        if (Math.max(from.x, to.x) < left - SLOPE || Math.min(from.x, to.x) > left + box.width + SLOPE) continue;

        // Only now read the shape, which costs more than the checks above.
        const shape = pseudo ? getComputedStyle(element, pseudo) : null;
        const x = left + (shape ? parseFloat(shape.left) : 0);
        const y = shape ? box.top + scrollY + parseFloat(shape.top) : edge;
        const wide = shape ? parseFloat(shape.width) : box.width;
        const tall = shape ? parseFloat(shape.height) : box.height;
        const covered = crossing(from, to, y - 4, y + tall + 4);
        if (!covered || !(wide > 0)) continue;

        const known = cuts.get(name)!;
        const points = Math.ceil(wide / STEP) + 1;
        let cut = known.get(element);
        if (!cut || cut.target.length !== points) {
          cut = {
            element,
            property,
            height: tall,
            target: new Float32Array(points).fill(1),
            shown: new Float32Array(points).fill(1),
            rest: 0,
          };
          known.set(element, cut);
        }
        const removed = brush(cut.target, covered[0] - x, covered[1] - x);
        cut.rest = REST_SECONDS;
        const amount = Math.min(Math.round(removed / 5), 24);
        for (let index = 0; index < amount; index++) {
          const along = covered[0] + (covered[1] - covered[0]) * Math.random();
          throwPowder(along - scrollX, y + tall / 2 - scrollY, speedX, speedY);
        }
      }
    }
  };

  const updateCuts = (seconds: number) => {
    for (const byElement of cuts.values()) {
      for (const [element, cut] of byElement) {
        if (!element.isConnected) {
          byElement.delete(element);
          continue;
        }
        cut.rest -= seconds;
        const follow = ease(16, seconds);
        const { target, shown } = cut;
        let full = true;
        const points: string[] = [];
        for (let index = 0; index < target.length; index++) {
          if (cut.rest <= 0) target[index] = Math.min(1, target[index] + seconds / REGROW_SECONDS);
          shown[index] += (target[index] - shown[index]) * follow;
          if (shown[index] < 0.995) full = false;
          // Past both ends of the shape, so its outline is never shaved off.
          const y = -4 + (1 - shown[index]) * (cut.height + 8);
          points.push(`${index * STEP}px ${y.toFixed(2)}px`);
        }
        if (full) {
          cut.element.style.removeProperty(cut.property);
          byElement.delete(element);
          continue;
        }
        const far = target.length * STEP;
        const low = cut.height + 6;
        cut.element.style.setProperty(
          cut.property,
          `polygon(-6px ${points[0].split(" ")[1]}, ${points.join(", ")}, ${far}px ${low}px, -6px ${low}px)`,
        );
      }
    }
  };

  const draw = (now: number) => {
    frame = requestAnimationFrame(draw);
    // After a pause, carry on from where it was instead of jumping.
    const seconds = Math.min((now - before) / 1000, 0.05);
    before = now;
    if (seconds <= 0) return;

    const from = lastPointer ?? pointer;
    const speedX = pointer && from ? clamp((pointer.x - from.x) / seconds, -TOP_SPEED, TOP_SPEED) : 0;
    const speedY = pointer && from ? clamp((pointer.y - from.y) / seconds, -TOP_SPEED, TOP_SPEED) : 0;
    const moving = speedX !== 0 || speedY !== 0;

    if (pointer) {
      const onPage = { x: pointer.x + scrollX, y: pointer.y + scrollY };
      if (location.pathname !== lastPath) {
        // A new page starts at its top. Nobody moved, so nothing is swept.
        lastPath = location.pathname;
        lastOnPage = null;
      }
      const scrolled = lastOnPage ? Math.abs(onPage.y - lastOnPage.y - (pointer.y - from!.y)) : 0;
      if (lastOnPage && scrolled < JUMP && (onPage.x !== lastOnPage.x || onPage.y !== lastOnPage.y)) {
        const slide = lastOnPage.y - onPage.y + (pointer.y - from!.y);
        sweep(lastOnPage, onPage, speedX, speedY + clamp(slide / seconds, -TOP_SPEED, TOP_SPEED));
      }
      lastOnPage = onPage;
    }

    // A swipe arrives in lumps; spread each one over the next few frames.
    const take = ease(9, seconds);
    wind.x += (clamp(swipe.x * 9, -TOP_SPEED, TOP_SPEED) - wind.x) * ease(10, seconds);
    wind.y += (clamp(swipe.y * 9, -TOP_SPEED, TOP_SPEED) - wind.y) * ease(10, seconds);
    swipe.x -= swipe.x * take;
    swipe.y -= swipe.y * take;

    context.clearRect(0, 0, width, height);
    const settle = Math.exp(-1.7 * seconds);
    for (const flake of flakes) {
      if (moving && pointer && from) {
        // Nearest point on this frame's move, so a quick flick leaves no gaps.
        const dx = pointer.x - from.x;
        const dy = pointer.y - from.y;
        const along = clamp(((flake.x - from.x) * dx + (flake.y - from.y) * dy) / (dx * dx + dy * dy), 0, 1);
        const away = Math.hypot(flake.x - from.x - dx * along, flake.y - from.y - dy * along);
        if (away < REACH) {
          const grip = smooth(1 - away / REACH) * ease(14, seconds);
          flake.pushX += (speedX * 0.75 - flake.pushX) * grip;
          flake.pushY += (speedY * 0.75 - flake.pushY) * grip;
        }
      }
      flake.pushX *= settle;
      flake.pushY *= settle;
      flake.phase += seconds * (0.5 + flake.depth * 0.5);
      const near = 0.35 + flake.depth * 0.65;
      flake.x += (Math.sin(flake.phase) * (8 + flake.depth * 12) + flake.pushX + wind.x * near) * seconds;
      flake.y += (28 + flake.depth * 44 + flake.pushY + wind.y * near) * seconds;

      const margin = 12;
      if (flake.x < -margin) flake.x += width + margin * 2;
      else if (flake.x > width + margin) flake.x -= width + margin * 2;
      if (flake.y > height + margin) {
        flake.y = -margin;
        flake.x = Math.random() * width;
        flake.pushX = flake.pushY = 0;
      } else if (flake.y < -height / 2) flake.y = -margin;

      const size = 2.5 + flake.depth * 3.5;
      context.globalAlpha = 0.4 + flake.depth * 0.5;
      context.drawImage(sprite, flake.x - size / 2, flake.y - size / 2, size, size);
    }

    powder = powder.filter((grain) => (grain.life -= seconds / 1.1) > 0);
    for (const grain of powder) {
      grain.speedX *= Math.exp(-2.2 * seconds);
      grain.speedY = grain.speedY * Math.exp(-2.2 * seconds) + 160 * seconds;
      grain.x += grain.speedX * seconds;
      grain.y += grain.speedY * seconds;
      context.globalAlpha = Math.min(1, grain.life * 1.6) * 0.9;
      context.drawImage(sprite, grain.x - grain.size / 2, grain.y - grain.size / 2, grain.size, grain.size);
    }
    updateCuts(seconds);
    lastPointer = pointer;
  };

  const forgetPointer = () => {
    pointer = lastPointer = lastOnPage = null;
  };
  const onMove = (event: PointerEvent) => {
    pointer = { x: event.clientX, y: event.clientY };
  };
  // A finger lands somewhere new; that is not a move from where it last was.
  const onDown = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") forgetPointer();
  };
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey) return; // Pinch to zoom.
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    // The snow goes the way the page goes.
    swipe.x = clamp(swipe.x - event.deltaX * unit * 0.4, -120, 120);
    swipe.y = clamp(swipe.y - event.deltaY * unit * 0.4, -120, 120);
  };

  const update = () => {
    const run = root.dataset.snow !== "off" && !calm.matches;
    paintSprite();
    if (run === frame > 0) return;
    if (run) {
      before = performance.now();
      frame = requestAnimationFrame(draw);
    } else {
      cancelAnimationFrame(frame);
      frame = 0;
      powder = [];
      resetCuts();
      forgetPointer();
      context.clearRect(0, 0, width, height);
    }
  };

  const listening = new AbortController();
  const passive = { passive: true, signal: listening.signal };
  addEventListener("pointermove", onMove, passive);
  addEventListener("pointerdown", onDown, passive);
  addEventListener("pointercancel", forgetPointer, passive);
  root.addEventListener("pointerleave", forgetPointer, passive);
  addEventListener("wheel", onWheel, passive);
  addEventListener("resize", resize, passive);
  calm.addEventListener("change", update, passive);
  const observer = new MutationObserver(update);
  observer.observe(root, { attributeFilter: ["data-theme", "data-snow"] });

  resize();
  update();
  return () => {
    listening.abort();
    observer.disconnect();
    cancelAnimationFrame(frame);
    resetCuts();
  };
}
