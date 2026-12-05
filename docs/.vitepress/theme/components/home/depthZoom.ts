// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Zooming by depth instead of by scale, for parts of a scene seen through a CSS `perspective`.
 *
 * WebKit rasterises a composited layer at the scale it is drawn at. A `scale()` that script
 * changes every frame therefore repaints the layer, and every layer inside it, on every frame;
 * on a phone that is what made the hero's opening scroll lag. A `translate` or `rotate` does not:
 * the painted layer is only moved.
 *
 * Under a perspective, scaling an object by `k` looks exactly the same as moving it along the
 * line from the eye so that its distance to the eye is divided by `k`: every point stays on the
 * same ray from the eye, so it projects to the same pixel. The functions here compute that move,
 * which lets a scene keep its look while carrying no scale at all.
 *
 * Coordinates are CSS pixels with y down and z towards the viewer, as in CSS transforms. Angles
 * are in degrees.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const RAD = Math.PI / 180;

/**
 * `v` with the rotation CSS applies for `rotateX(ax) rotateY(ay)` undone: from a parent's axes into
 * the rotated element's own.
 */
export function unrotate(v: Vec3, ax: number, ay: number): Vec3 {
  const [cx, sx, cy, sy] = [
    Math.cos(ax * RAD),
    Math.sin(ax * RAD),
    Math.cos(ay * RAD),
    Math.sin(ay * RAD),
  ];
  const y = v.y * cx + v.z * sx;
  const z = -v.y * sx + v.z * cx;
  return { x: v.x * cy - z * sy, y, z: v.x * sy + z * cy };
}

/**
 * The translation that stands in for `scale(k)` about `origin`: moving the unscaled object by it
 * puts every point on the ray from `eye` that the scaled one occupied, so the two look the same.
 * Any translation the scaled object had after its scale must be divided by `k` as well, and so
 * must the depth (z) of anything inside it: a 2D `scale()` leaves z alone, the move scales it.
 */
export function depthFor(eye: Vec3, origin: Vec3, k: number): Vec3 {
  const f = 1 - 1 / k;
  return { x: (eye.x - origin.x) * f, y: (eye.y - origin.y) * f, z: (eye.z - origin.z) * f };
}

/**
 * `scale(k)` for an element on its own, as a transform to append in its place: a perspective of
 * the element's own and a move towards it. A point at depth z under a perspective d is drawn
 * d / (d − z) times as large about the element's transform origin, so moving by d(1 − 1/k)
 * looks exactly like the scale, while the transform's own scale stays 1.
 */
export function zoomByDepth(k: number, d = 1000): string {
  return `perspective(${d}px) translateZ(${(d * (1 - 1 / k)).toFixed(3)}px)`;
}
