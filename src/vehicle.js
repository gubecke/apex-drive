import * as THREE from 'three';
import { clamp, lerp, smoothstep, damp } from './utils.js';
import { COLLISION_GROUPS } from './groups.js';

const TAU = Math.PI * 2;

/**
 * Pure physics vehicle. No rendering or DOM here, so it can also run in Node
 * for tuning and automated checks.
 */
export class Vehicle {
  constructor({ world, RAPIER, spec }) {
    this.world = world;
    this.RAPIER = RAPIER;
    this.spec = spec;

    // Dynamic state exposed for HUD, camera, audio and effects.
    this.forwardSpeed = 0;
    this.lateralSpeed = 0;
    this.planarSpeed = 0;
    this.speedKmh = 0;
    this.slipAngle = 0;
    this.slipAmount = 0;
    this.gear = 1;
    this.rpm = spec.idle;
    this.rpmNorm = 0;
    this.reversing = false;
    this.shiftTimer = 0;
    this.contacts = 4;
    this.grounded = true;
    this.steerAngle = 0;
    this.throttle = 0;
    this.brake = 0;
    this.handbrake = false;
    this.offRoad = false;
    this.wheelSpin = [0, 0, 0, 0];
    this._hasUpdated = false;

    this._q = new THREE.Quaternion();
    this._fwd = new THREE.Vector3(0, 0, 1);
    this._left = new THREE.Vector3(1, 0, 0);
    this._up = new THREE.Vector3(0, 1, 0);
    this._vel = new THREE.Vector3();
    this._ang = new THREE.Vector3();

    this._createPhysics();
  }

  get restHeight() {
    const R = this.spec.wheelRadius;
    return R + (this.spec.restLength - 0.085) - this.spec.hardpointY;
  }

  _createPhysics() {
    const { world, RAPIER, spec } = this;
    const spawnY = this.restHeight;

    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0, spawnY, 0)
        .setLinearDamping(0.015)
        .setAngularDamping(0.62)
        .setCanSleep(false)
        .setCcdEnabled(true)
    );

    const halfLen = spec.kind === 'bandit' ? 2.18 : spec.kind === 'falcon' ? 2.12 : 1.92;
    const desc = RAPIER.ColliderDesc.cuboid(0.88, 0.2, halfLen)
      .setTranslation(0, -0.1, 0)
      .setMass(spec.mass)
      .setFriction(0.35)
      .setRestitution(0.08)
      .setCollisionGroups(COLLISION_GROUPS.car)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    this.collider = world.createCollider(desc, this.body);
    this.colliderHandle = this.collider.handle;

    this.controller = world.createVehicleController(this.body);
    this.controller.setIndexForwardAxis = 2;

    this.wheels = [];
    const positions = [
      [-spec.trackHalf, spec.axleFront],
      [spec.trackHalf, spec.axleFront],
      [-spec.trackHalf, spec.axleRear],
      [spec.trackHalf, spec.axleRear],
    ];
    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const [x, z] = positions[i];
      const radius = isFront ? spec.wheelRadius : (spec.wheelRadiusRear || spec.wheelRadius);
      this.controller.addWheel(
        { x, y: spec.hardpointY, z },
        { x: 0, y: -1, z: 0 },
        { x: -1, y: 0, z: 0 },
        spec.restLength,
        radius
      );
      this.controller.setWheelMaxSuspensionTravel(i, spec.maxTravel);
      this.controller.setWheelSuspensionStiffness(i, spec.stiffness);
      this.controller.setWheelSuspensionCompression(i, spec.suspensionComp);
      this.controller.setWheelSuspensionRelaxation(i, spec.suspensionRelax);
      this.controller.setWheelMaxSuspensionForce(i, spec.maxSuspensionForce);
      this.controller.setWheelFrictionSlip(i, isFront ? spec.gripFront : spec.gripRear);
      this.controller.setWheelSideFrictionStiffness(i, 1.0);
      this.wheels.push({ x, z, radius, isFront });
    }
  }

  dispose() {
    try {
      if (this.controller && this.controller.free) this.controller.free();
    } catch (err) {
      // Controller may already be freed with the world.
    }
    if (this.world && this.body) {
      try {
        this.world.removeRigidBody(this.body);
      } catch (err) {
        // World might already be gone during teardown.
      }
    }
  }

  placeAt(x, z, yaw) {
    const y = this.restHeight;
    const half = yaw / 2;
    this.body.setTranslation({ x, y, z }, true);
    this.body.setRotation({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.gear = 1;
    this.reversing = false;
    this.shiftTimer = 0;
    this.rpm = this.spec.idle;
    this.steerAngle = 0;
    for (let i = 0; i < 4; i++) {
      this.controller.setWheelSteering(i, 0);
      this.controller.setWheelEngineForce(i, 0);
      this.controller.setWheelBrake(i, 0);
    }
    this._readState();
  }

  _readState() {
    const r = this.body.rotation();
    this._q.set(r.x, r.y, r.z, r.w);
    this._fwd.set(0, 0, 1).applyQuaternion(this._q);
    this._left.set(1, 0, 0).applyQuaternion(this._q);
    this._up.set(0, 1, 0).applyQuaternion(this._q);
    const v = this.body.linvel();
    this._vel.set(v.x, v.y, v.z);
    const a = this.body.angvel();
    this._ang.set(a.x, a.y, a.z);
    this.forwardSpeed = this._vel.dot(this._fwd);
    this.lateralSpeed = this._vel.dot(this._left);
    this.planarSpeed = Math.hypot(this.forwardSpeed, this.lateralSpeed);
    this.speedKmh = this.planarSpeed * 3.6;
    this.slipAngle = Math.atan2(this.lateralSpeed, Math.abs(this.forwardSpeed) + 0.4);
    this.slipAmount = clamp((Math.abs(this.lateralSpeed) - 1.1) / 6.5, 0, 1);
  }

  update(dt, controls = {}, env = {}) {
    const { spec } = this;
    this._readState();

    const throttle = clamp(controls.throttle || 0, 0, 1);
    const brake = clamp(controls.brake || 0, 0, 1);
    const steerInput = clamp(controls.steer || 0, -1, 1);
    const handbrake = !!controls.handbrake;
    const onRoad = env.onRoad !== false;
    const tcOn = env.tc !== false;
    const offRoad = !onRoad;

    this.throttle = throttle;
    this.brake = brake;
    this.handbrake = handbrake;
    this.offRoad = offRoad;

    // Contact state comes from the previous controller update.
    let contacts = 4;
    if (this._hasUpdated) {
      contacts = 0;
      for (let i = 0; i < 4; i++) {
        if (this.controller.wheelIsInContact(i)) contacts++;
      }
    }
    this.contacts = contacts;
    const grounded = contacts >= 2;
    this.grounded = grounded;

    // Direction logic: hold brake at a standstill to engage reverse, press
    // throttle while rolling backwards to brake and shift back to drive.
    if (!this.reversing && brake > 0.05 && this.forwardSpeed < 0.6 && throttle < 0.05) {
      this.reversing = true;
      this.gear = 1;
    }
    if (this.reversing && throttle > 0.05 && this.forwardSpeed > -0.6) {
      this.reversing = false;
      this.gear = 1;
    }

    let engineInput = 0;
    let brakePedal = 0;
    if (this.reversing) {
      engineInput = -brake;
      brakePedal = throttle;
    } else {
      engineInput = throttle;
      brakePedal = brake;
    }

    const R = spec.wheelRadius;
    const wheelRps = Math.max(0.1, Math.abs(this.forwardSpeed)) / R;
    const rpmFor = (ratio) => wheelRps * ratio * spec.finalDrive * (60 / TAU);

    // Automatic gearbox with a short torque cut on each shift.
    if (this.shiftTimer > 0) {
      this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    } else if (!this.reversing) {
      const rNow = rpmFor(spec.gears[this.gear - 1]);
      if (engineInput > 0.1 && this.gear < spec.gears.length && rNow > spec.shiftUp) {
        this.gear += 1;
        this.shiftTimer = 0.2;
      } else if (this.gear > 1 && rNow < spec.shiftDown) {
        this.gear -= 1;
        this.shiftTimer = 0.14;
      }
    }

    let ratio;
    let rpmRaw;
    if (this.reversing) {
      ratio = spec.reverseRatio;
      rpmRaw = clamp(rpmFor(ratio), spec.idle, spec.redline);
      if (Math.abs(this.forwardSpeed) < 1.6) {
        const launch = spec.idle + 0.3 * (spec.launchRpm - spec.idle) * Math.abs(engineInput) * (1 - Math.abs(this.forwardSpeed) / 1.6);
        rpmRaw = Math.max(rpmRaw, launch);
      }
    } else {
      ratio = spec.gears[this.gear - 1];
      rpmRaw = rpmFor(ratio);
      if (this.forwardSpeed < 2.4) {
        const launch =
          spec.idle + engineInput * (spec.launchRpm - spec.idle) * (1 - clamp(this.forwardSpeed / 2.4, 0, 1));
        rpmRaw = Math.max(rpmRaw, launch * (this.gear === 1 ? 1 : 0.8));
      }
      rpmRaw = clamp(rpmRaw, spec.idle, spec.redline + 140);
    }

    this.rpmTarget = rpmRaw;
    this.rpm = damp(this.rpm, rpmRaw, 10, dt);
    this.rpmNorm = clamp((this.rpm - spec.idle) / (spec.redline - spec.idle), 0, 1);

    // Torque curve lookup
    const curve = spec.torqueCurve;
    const curvePos = clamp((rpmRaw - spec.idle) / (spec.redline - spec.idle), 0, 1) * (curve.length - 1);
    const ci = Math.min(Math.floor(curvePos), curve.length - 2);
    let torqueFactor = lerp(curve[ci], curve[ci + 1], curvePos - ci);
    if (rpmRaw > spec.redline - 260) {
      torqueFactor *= clamp((spec.redline + 140 - rpmRaw) / 400, 0, 1);
    }

    // Drive force at the wheels, capped by tyre grip (mass × max acceleration).
    let driveForce = 0;
    if (grounded && Math.abs(engineInput) > 0.001) {
      const torque = spec.maxTorque * torqueFactor;
      let force = (torque * ratio * spec.finalDrive * spec.efficiency) / R;
      let cap = spec.mass * spec.maxAccel;
      if (this.reversing) {
        force *= 0.62;
        cap *= 0.45;
      }
      force = Math.min(force, cap);
      let factor = engineInput;
      if (this.shiftTimer > 0) factor *= 0.08;
      if (handbrake) factor *= 0.58;
      if (offRoad) factor *= spec.offRoadPower;
      if (tcOn && spec.tcEffect > 0) {
        const slide = clamp((Math.abs(this.lateralSpeed) - 1.0) / 5.5, 0, 1);
        const spinPenalty = handbrake ? 0.55 : 0;
        factor *= 1 - spec.tcEffect * Math.max(slide, spinPenalty) * 0.72;
      }
      driveForce = force * factor;
    }

    const engineForces = [0, 0, 0, 0];
    if (spec.drive === 'awd') {
      const fShare = spec.awdFront;
      engineForces[0] = engineForces[1] = driveForce * fShare * 0.5;
      engineForces[2] = engineForces[3] = driveForce * (1 - fShare) * 0.5;
    } else {
      engineForces[2] = engineForces[3] = driveForce * 0.5;
    }

    // Brakes
    let bF = 0;
    let bR = 0;
    if (brakePedal > 0.01) {
      bF = brakePedal * spec.brakeForce * spec.brakeBias;
      bR = brakePedal * spec.brakeForce * (1 - spec.brakeBias);
    }
    if (handbrake) {
      bR = Math.max(bR, spec.handbrakeForce);
      if (this.planarSpeed < 1.8) {
        bF = Math.max(bF, 22);
        bR = Math.max(bR, 46);
      }
    }
    if (throttle < 0.02 && brake < 0.02 && !handbrake) {
      const coast = this.planarSpeed > 0.9 ? 2.2 : 9.5;
      bF += coast;
      bR += coast;
    }
    if (!grounded) {
      bF = 0;
      bR = 0;
    }

    // Tyre grip (Rapier friction-slip unit). Lower on grass, in rain/night
    // and when sliding the rear.
    const surfaceGrip = clamp(Number.isFinite(env.grip) ? env.grip : 1, 0.5, 1.15);
    const gripMul = (offRoad ? spec.offRoadGrip : 1) * surfaceGrip;
    const gripF = spec.gripFront * gripMul;
    let gripR = spec.gripRear * gripMul;
    if (handbrake) {
      gripR = spec.gripRear * spec.handbrakeGrip * gripMul;
    }

    // Speed-sensitive steering lock. More lock is available while sliding so
    // the driver can countersteer a drift at speed.
    const baseLock = lerp(1.0, spec.steerMinFactor, smoothstep(0, spec.steerFalloffSpeed, this.planarSpeed));
    const slipAbs = Math.abs(this.slipAngle);
    const slideLock = smoothstep(0.1, 0.48, slipAbs) * 0.42 + (handbrake ? 0.22 : 0);
    const lockFactor = Math.min(0.86, baseLock + slideLock);
    const steerAngle = steerInput * spec.maxSteer * lockFactor;
    this.steerAngle = steerAngle;

    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      this.controller.setWheelEngineForce(i, engineForces[i]);
      this.controller.setWheelBrake(i, isFront ? bF : bR);
      this.controller.setWheelSteering(i, isFront ? steerAngle : 0);
      this.controller.setWheelFrictionSlip(i, isFront ? gripF : gripR);
    }

    // Aerodynamic drag and downforce (impulses are per-step, not persistent).
    const dragK = spec.drag * (offRoad ? 1.65 : 1);
    const dragX = -dragK * this._vel.x * this.planarSpeed;
    const dragZ = -dragK * this._vel.z * this.planarSpeed;
    const down = grounded ? spec.downforce * Math.min(this.planarSpeed * this.planarSpeed, 6500) : 0;
    this.body.applyImpulse({ x: dragX * dt, y: -down * dt, z: dragZ * dt }, true);

    // Soft rollover protection: damp roll rate when the car is upright-ish.
    // (The low centre of mass does most of the work; this keeps big slides catchable.)
    if (grounded) {
      const up = this._up;
      const fwd = this._fwd;
      const rollAxis = fwd;
      const rollRate = this._ang.dot(rollAxis);
      const lean = up.dot(this._left); // positive when leaning to the car's left
      const rollTorque = (-rollRate * 2200 - lean * 6800) * Math.min(1, this.planarSpeed / 14 + 0.35);
      this.body.applyTorqueImpulse(
        { x: rollAxis.x * rollTorque * dt, y: rollAxis.y * rollTorque * dt, z: rollAxis.z * rollTorque * dt },
        true
      );

      // Electronic stability assist: once a slide grows past normal cornering
      // slip, gently yaw the car back in line. It switches off while the
      // handbrake is held so drifts stay fully in the driver's hands.
      if (!handbrake) {
        const over = smoothstep(1.7, 5.2, Math.abs(this.lateralSpeed)) * smoothstep(4, 12, this.planarSpeed);
        if (over > 0.001) {
          const yawImpulse = this.lateralSpeed * 560 * over * dt;
          this.body.applyTorqueImpulse({ x: 0, y: yawImpulse, z: 0 }, true);
        }
      }
    }

    // Pass only the ground layer to the wheel ray casts so debris and cones
    // never catch a wheel ray; the chassis collider still hits them.
    this.controller.updateVehicle(dt, undefined, COLLISION_GROUPS.wheelRay);
    this._hasUpdated = true;
  }

  getGearLabel() {
    if (this.reversing) return 'R';
    if (this.planarSpeed < 0.25 && this.throttle < 0.02) return 'N';
    return String(this.gear);
  }

  // Forward vector (world space) copied into `out`.
  getForward(out) {
    const r = this.body.rotation();
    this._q.set(r.x, r.y, r.z, r.w);
    return out.set(0, 0, 1).applyQuaternion(this._q);
  }

  getYaw() {
    const r = this.body.rotation();
    // Yaw of the local +Z forward axis around world Y.
    return Math.atan2(2 * (r.w * r.y + r.x * r.z), 1 - 2 * (r.y * r.y + r.x * r.x));
  }

  getWheelSpin(i) {
    return this.controller.wheelRotation(i) || 0;
  }

  getSuspensionLength(i) {
    const l = this.controller.wheelSuspensionLength(i);
    return l === null || l === undefined ? this.spec.restLength : l;
  }
}
