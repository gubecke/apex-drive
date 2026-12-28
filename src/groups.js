// Collision layers. Rapier packs membership in the upper 16 bits and the
// filter mask in the lower 16 bits of a 32-bit integer.

export const GROUP = {
  GROUND: 0x0001,
  OBSTACLE: 0x0002,
  CONE: 0x0004,
  CAR: 0x0008,
};

export const COLLISION_GROUPS = {
  ground: ((GROUP.GROUND << 16) | 0xffff) >>> 0,
  obstacle: ((GROUP.OBSTACLE << 16) | 0xffff) >>> 0,
  cone: ((GROUP.CONE << 16) | (GROUP.GROUND | GROUP.OBSTACLE | GROUP.CONE | GROUP.CAR)) >>> 0,
  car: ((GROUP.CAR << 16) | (GROUP.GROUND | GROUP.OBSTACLE | GROUP.CONE)) >>> 0,
  // Wheel rays only consider the ground collider.
  wheelRay: ((GROUP.GROUND << 16) | GROUP.GROUND) >>> 0,
};
