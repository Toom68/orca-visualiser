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
});

describe('camera rotate', () => {
  it('follows the pointer tangentially, including wraparound', () => {
    const cam = new Camera();
    cam.grab(Math.PI - 0.05);
    cam.dragTo(-Math.PI + 0.05, 0.016);
    expect(cam.rot).toBeCloseTo(0.1, 5);
  });

  it('decays release inertia to rest', () => {
    const cam = new Camera();
    cam.grab(0);
    cam.dragTo(0.5, 0.016);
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
    cam.grab(0);
    cam.dragTo(0.4, 0.016);
    const rot = cam.rot;
    cam.update(0.016, false);
    expect(cam.rot).toBe(rot);
    cam.release(true);
    cam.update(0.016, true);
    expect(cam.rot).toBe(rot);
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
