export type GestureStroke = { x: number; y: number; atMs: number }[];

type Point = [number, number];
type Knot = { point: Point; distance: number; required: boolean };

const maxStrokes = 8;
const maxPoints = 128;
const maxDurationMs = 3000;
const maxPixel = 0x7fff_ffff;
const sampleIntervalMs = 16;
const cubicSubdivisions = 64;

function readPath(value: unknown): Point[] | undefined {
  if (!Array.isArray(value) || value.length < 2 || value.length > maxPoints) return;
  const points: Point[] = [];
  for (const point of value) {
    if (!Array.isArray(point) || point.length !== 2) return;
    const [x, y] = point;
    if (!isPixel(x) || !isPixel(y)) return;
    points.push([x, y]);
  }
  return points;
}

function isPixel(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= maxPixel;
}

function mix(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function cubic(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const ab = mix(a, b, t);
  const bc = mix(b, c, t);
  const cd = mix(c, d, t);
  return mix(mix(ab, bc, t), mix(bc, cd, t), t);
}

function measure(points: Point[], bezier: boolean): Knot[] {
  const knots: Knot[] = [{ point: points[0], distance: 0, required: true }];
  function append(point: Point, required: boolean) {
    const previous = knots[knots.length - 1];
    const length = Math.hypot(point[0] - previous.point[0], point[1] - previous.point[1]);
    if (length > 0) knots.push({ point, distance: previous.distance + length, required });
    else if (required) previous.required = true;
  }
  if (bezier) {
    for (let start = 0; start < points.length - 1; start += 3) {
      const [a, b, c, d] = [points[start], points[start + 1], points[start + 2], points[start + 3]];
      for (let step = 1; step < cubicSubdivisions; step++) {
        // Keep curve-defining samples even when a short duration fits no regular time ticks.
        append(cubic(a, b, c, d, step / cubicSubdivisions), step % (cubicSubdivisions / 4) === 0);
      }
      append(d, true);
    }
  } else {
    for (const point of points.slice(1)) append(point, true);
  }
  return knots;
}

function ease(t: number): number {
  return t * t * (3 - 2 * t);
}

function inverseEase(distanceFraction: number): number {
  return 0.5 - Math.sin(Math.asin(1 - 2 * distanceFraction) / 3);
}

function sample(knots: Knot[], fromMs: number, toMs: number, eased: boolean): GestureStroke {
  const length = knots[knots.length - 1].distance;
  const duration = toMs - fromMs;
  const stroke: GestureStroke = [];
  const emit = ([x, y]: Point, atMs: number, required = true) => {
    const point = { x: Math.round(x), y: Math.round(y), atMs };
    const previous = stroke.at(-1);
    if (required || previous?.x !== point.x || previous.y !== point.y) stroke.push(point);
  };
  emit(knots[0].point, fromMs);
  let tick = (Math.floor(fromMs / sampleIntervalMs) + 1) * sampleIntervalMs;
  for (let index = 1; index < knots.length; index++) {
    const knot = knots[index];
    const last = index === knots.length - 1;
    const fraction = knot.distance / length;
    const atMs = last ? toMs : fromMs + duration * (eased ? inverseEase(fraction) : fraction);
    while (tick < atMs) {
      const previous = knots[index - 1];
      const timeFraction = (tick - fromMs) / duration;
      const position = length * (eased ? ease(timeFraction) : timeFraction);
      const t = Math.max(
        0,
        Math.min(1, (position - previous.distance) / (knot.distance - previous.distance)),
      );
      emit(mix(previous.point, knot.point, t), tick, false);
      tick += sampleIntervalMs;
    }
    if (knot.required) {
      emit(knot.point, atMs);
      if (tick === atMs) tick += sampleIntervalMs;
    }
  }
  return stroke;
}

/** Plans one batch in screenshot pixels; clocks do not reset between strokes. */
export function planGesture(args: Record<string, unknown>): GestureStroke[] | undefined {
  const style = args.path_style === undefined ? "continuous" : args.path_style;
  if (style !== "continuous" && style !== "linear" && style !== "bezier" && style !== "segmented")
    return;
  const profile = args.speed_profile === undefined ? "uniform" : args.speed_profile;
  if (profile !== "uniform" && profile !== "ease_in_out") return;
  if ((args.path === undefined) === (args.paths === undefined)) return;
  const input = args.paths === undefined ? [args.path] : args.paths;
  if (!Array.isArray(input) || input.length === 0 || input.length > maxStrokes) return;
  const paths: Point[][] = [];
  let pointCount = 0;
  for (const value of input) {
    const path = readPath(value);
    if (!path) return;
    pointCount += path.length;
    if (pointCount > maxPoints) return;
    if (style === "linear" && path.length !== 2) return;
    if (style === "bezier" && (path.length - 1) % 3 !== 0) return;
    if (style === "segmented") {
      if (paths.length + path.length - 1 > maxStrokes) return;
      for (let index = 1; index < path.length; index++) paths.push([path[index - 1], path[index]]);
    } else paths.push(path);
  }

  const duration =
    args.duration_ms === undefined ? Math.min(maxDurationMs, 500 * paths.length) : args.duration_ms;
  if (
    typeof duration !== "number" ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    duration > maxDurationMs
  )
    return;
  const measured = paths.map((path) => measure(path, style === "bezier"));
  const lengths = measured.map((knots) => knots[knots.length - 1].distance);
  // Zero movement would press and release without dragging.
  if (lengths.some((length) => length === 0)) return;
  const totalLength = lengths.reduce((sum, length) => sum + length, 0);
  let distance = 0;
  let fromMs = 0;
  return measured.map((knots, index) => {
    distance += lengths[index];
    const toMs = index === measured.length - 1 ? duration : (duration * distance) / totalLength;
    const stroke = sample(knots, fromMs, toMs, profile === "ease_in_out");
    fromMs = toMs;
    return stroke;
  });
}
