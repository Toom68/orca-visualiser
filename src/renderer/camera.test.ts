import { describe, expect, it } from 'vitest';
import { Camera, DEFAULT_ZOOM_INDEX, ZOOM_STEPS, hitTestNode } from './camera';

describe('camera zoom detents', () => {
  it('starts at the default index with zoom 1', () => {
    const cam = new Camera();
    expect(cam.zoomIndex).toBe(DEFAULT_ZOOM_INDEX);
    expect(cam.zoom).toBe(1);
  });

  it('moves one detent per unit and reports what actually changed', () => {
    const cam = new Camera();
    expect(cam.zoomBy(1)).toBe(1);
    expect(cam.zoom).toBe(ZOOM_STEPS[DEFAULT_ZOOM_INDEX + 1]);
    expect(cam.zoomBy(-2)).toBe(-2);
    expect(cam.zoom).toBe(ZOOM_STEPS[DEFAULT_ZOOM_INDEX - 1]);
  });

  it('accumulates fractional input until a detent is crossed', () => {
    const cam = new Camera();
    expect(cam.zoomBy(0.4)).toBe(0);
    expect(cam.zoomBy(0.4)).toBe(0);
    expect(cam.zoomBy(0.4)).toBe(1);
  });

  it('clamps at the bounds without overshooting', () => {
    const cam = new Camera();
    expect(cam.zoomBy(100)).toBe(ZOOM_STEPS.length - 1 - DEFAULT_ZOOM_INDEX);
    expect(cam.zoomIndex).toBe(ZOOM_STEPS.length - 1);
    expect(cam.zoomBy(100)).toBe(0);
    expect(cam.zoomBy(-100)).toBe(-(ZOOM_STEPS.length - 1));
    expect(cam.zoomIndex).toBe(0);
  });

  it('keeps the world point under the cursor pinned while easing', () => {
    const cam = new Camera();
    // World point (300, 200) is under cursor (300, 200) at zoom 1, offset 0.
    cam.zoomBy(1, 300, 200);
    for (let i = 0; i < 400; i++) cam.update(0.016, false);
    expect(cam.zoomC).toBeCloseTo(cam.zoom, 4);
    // After settling, screen = world * zoomC + offset still maps to (300, 200).
    expect(300 * cam.zoomC + cam.ox).toBeCloseTo(300, 4);
    expect(200 * cam.zoomC + cam.oy).toBeCloseTo(200, 4);
  });
});

describe('camera pan', () => {
  it('shifts the offset by exactly the pointer delta', () => {
    const cam = new Camera();
    cam.grabPan(100, 100);
    cam.dragTo(140, 90, 0, 0.016);
    cam.dragTo(90, 130, 0, 0.016);
    expect(cam.ox).toBeCloseTo(-10, 6);
    expect(cam.oy).toBeCloseTo(30, 6);
    cam.release(false);
  });

  it('carries no inertia after release', () => {
    const cam = new Camera();
    cam.grabPan(0, 0);
    cam.dragTo(40, 0, 0, 0.016);
    cam.release(true);
    const ox = cam.ox;
    for (let i = 0; i < 60; i++) cam.update(0.016, false);
    expect(cam.ox).toBe(ox);
  });
});

describe('camera rotate (modifier drag)', () => {
  it('follows the pointer tangentially, including wraparound', () => {
    const cam = new Camera();
    cam.grabRotate(Math.PI - 0.05);
    cam.dragTo(0, 0, -Math.PI + 0.05, 0.016);
    expect(cam.rot).toBeCloseTo(0.1, 5);
  });

  it('decays release inertia to rest', () => {
    const cam = new Camera();
    cam.grabRotate(0);
    cam.dragTo(0, 0, 0.5, 0.016);
    cam.release(true);
    const before = cam.rot;
    for (let i = 0; i < 200; i++) cam.update(0.016, false);
    expect(cam.rot).toBeGreaterThan(before);
    const settled = cam.rot;
    cam.update(0.016, false);
    expect(cam.rot).toBeCloseTo(settled, 6);
  });

  it('does not move on its own while grabbed or under reduced motion', () => {
    const cam = new Camera();
    cam.grabRotate(0);
    cam.dragTo(0, 0, 0.4, 0.016);
    const rot = cam.rot;
    cam.update(0.016, false);
    expect(cam.rot).toBe(rot);
    cam.release(true);
    cam.update(0.016, true);
    expect(cam.rot).toBe(rot);
  });
});

describe('camera reset', () => {
  it('returns to centre, default detent and zero rotation', () => {
    const cam = new Camera();
    cam.grabPan(0, 0);
    cam.dragTo(80, -30, 0, 0.016);
    cam.release(false);
    cam.zoomBy(2, 10, 10);
    cam.grabRotate(0);
    cam.dragTo(0, 0, 0.9, 0.016);
    cam.release(false);
    cam.reset();
    expect(cam.rot).toBe(0);
    expect(cam.ox).toBe(0);
    expect(cam.oy).toBe(0);
    expect(cam.zoomIndex).toBe(DEFAULT_ZOOM_INDEX);
    expect(cam.zoomC).toBe(1);
  });
});

describe('hitTestNode', () => {
  const nodes = [
    { id: 'a', x: 0, y: 0, r: 10 },
    { id: 'b', x: 100, y: 0, r: 10 },
  ];

  it('hits the nearest node inside its disc plus pad', () => {
    expect(hitTestNode(nodes, 12, 0)?.id).toBe('a');
    expect(hitTestNode(nodes, 90, 0)?.id).toBe('b');
    expect(hitTestNode(nodes, 0, 0)?.id).toBe('a');
  });

  it('misses empty space', () => {
    expect(hitTestNode(nodes, 50, 0)).toBeNull();
    expect(hitTestNode(nodes, 0, 40)).toBeNull();
  });

  it('prefers the nearer node when pads overlap', () => {
    const close = [
      { id: 'a', x: 0, y: 0, r: 10 },
      { id: 'b', x: 18, y: 0, r: 10 },
    ];
    expect(hitTestNode(close, 9, 0, 6)?.id).toBe('a');
    expect(hitTestNode(close, 12, 0, 6)?.id).toBe('b');
  });
});
