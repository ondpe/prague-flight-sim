import * as THREE from 'three';
import type { AeroSurfaceSpec, AircraftSpec } from '../aircraft/types';
import {
  DEG_TO_RAD,
  G,
  M_TO_FT,
  MPS_TO_FPM,
  MPS_TO_KT,
  RAD_TO_DEG,
  sampleISA,
  tasToIas,
} from './atmosphere';
import type { TerrainQuery } from './terrainQuery';

export interface ControlInputs {
  /** Pitch stick [-1..+1]: positive = pull back (nose up) */
  pitch: number;
  /** Roll stick [-1..+1]: positive = bank right */
  roll: number;
  /** Rudder [-1..+1]: positive = right rudder (yaw right) */
  yaw: number;
  /** Elevator trim [-1..+1]: positive = nose up */
  trim: number;
  /** Engine running toggle (0 key) */
  engineOn: boolean;
  /** Throttle [0..1] (keys 1..9 -> 0%..100%) */
  throttle: number;
  /** Flap notch index */
  flapNotch: number;
  /** Desired gear down state (G key if retractable) */
  gearDown: boolean;
  /** Left toe brake [0..1] (comma key) */
  brakeLeft: number;
  /** Right toe brake [0..1] (period key) */
  brakeRight: number;
  /** Parking brake engaged (Space key) */
  parkingBrake: boolean;
  /** Auto-rudder yaw coordination helper */
  autoYaw: boolean;
}

export interface AircraftTelemetry {
  iasKt: number;
  tasKt: number;
  gsKt: number;
  altitudeFt: number;
  aglFt: number;
  vsiFpm: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  aoaDeg: number;
  betaDeg: number;
  /** Slip/skid ball [-1..+1]: positive = ball to right (need right rudder) */
  slipBall: number;
  /** Turn rate in deg/sec (3 deg/sec = standard rate turn) */
  turnRateDegS: number;
  rpm: number;
  engineOn: boolean;
  flapDeg: number;
  gearPos: number; // 1 = down, 0 = up
  onGround: boolean;
  stallWarning: boolean;
  gLoad: number;
  /** Flight path vector relative to nose in body radians */
  fpvPitchRad: number;
  fpvYawRad: number;
}

const _vTmp1 = new THREE.Vector3();
const _vTmp2 = new THREE.Vector3();
const _vForce = new THREE.Vector3();
const _vTorque = new THREE.Vector3();
const _vWorldForce = new THREE.Vector3();
const _qInv = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();

/**
 * 6-DoF Component Build-Up Flight Dynamics Model.
 * World frame (Three.js ENU): +X East, +Y Up, -Z North.
 * Body frame: +X Right wing, +Y Up, -Z Nose forward.
 */
export class FlightDynamicsModel {
  spec: AircraftSpec;

  /** World position of CG (meters) */
  readonly position = new THREE.Vector3();
  /** World linear velocity (m/s) */
  readonly velocity = new THREE.Vector3();
  /** Body-to-World orientation quaternion */
  readonly orientation = new THREE.Quaternion();
  /** Body-frame angular velocity [wx(pitch+), wy(yawL+), wz(rollL+)] (rad/s) */
  readonly angularVelocity = new THREE.Vector3();

  /** Smoothed physical state variables */
  flapNormalized = 0; // 0..1
  gearPosition = 1;   // 0=up, 1=down
  rpm = 650;
  private smoothSlipBall = 0;
  private smoothGLoad = 1;
  private lastNonGravBodyAcc = new THREE.Vector3(0, G, 0);
  onGround = true;

  constructor(spec: AircraftSpec) {
    this.spec = spec;
    this.rpm = spec.engine.idleRpm;
  }

  setAircraft(spec: AircraftSpec): void {
    this.spec = spec;
    this.gearPosition = 1;
    this.flapNormalized = 0;
    this.rpm = spec.engine.idleRpm;
  }

  /** Place aircraft at exact position, heading (deg true), airspeed (m/s), optional pitch (deg) */
  reset(
    x: number,
    y: number,
    z: number,
    headingDeg: number,
    speedMps: number,
    pitchDeg = 0,
    onGround = false,
  ): void {
    this.position.set(x, y, z);
    const yawRad = -headingDeg * DEG_TO_RAD;
    const pitchRad = pitchDeg * DEG_TO_RAD;
    const euler = new THREE.Euler(pitchRad, yawRad, 0, 'YXZ');
    this.orientation.setFromEuler(euler);

    _forward.set(0, 0, -1).applyQuaternion(this.orientation);
    this.velocity.copy(_forward).multiplyScalar(speedMps);
    this.angularVelocity.set(0, 0, 0);
    this.onGround = onGround;
    this.gearPosition = 1;
    this.flapNormalized = 0;
    this.rpm = speedMps > 5 ? this.spec.engine.maxRpm * 0.72 : this.spec.engine.idleRpm;
    this.smoothSlipBall = 0;
    this.smoothGLoad = 1;
    this.lastNonGravBodyAcc.set(0, G, 0);
  }

  /** Advance physics by one fixed step (recommended dt = 1/120 s) */
  step(dt: number, inputs: ControlInputs, terrain: TerrainQuery): void {
    const spec = this.spec;
    const atm = sampleISA(this.position.y);

    // Smooth actuator dynamics (flaps ~4s full travel, gear ~6s)
    const maxFlap = spec.flapDetentsDeg[spec.flapDetentsDeg.length - 1] || 1;
    const targetFlapDeg = spec.flapDetentsDeg[Math.min(inputs.flapNotch, spec.flapDetentsDeg.length - 1)] ?? 0;
    const targetFlapNorm = targetFlapDeg / maxFlap;
    this.flapNormalized += Math.max(-dt * 0.35, Math.min(dt * 0.35, targetFlapNorm - this.flapNormalized));

    const targetGear = spec.retractableGear ? (inputs.gearDown ? 1 : 0) : 1;
    this.gearPosition += Math.max(-dt * 0.22, Math.min(dt * 0.22, targetGear - this.gearPosition));

    _qInv.copy(this.orientation).invert();

    // Body-frame air velocity (wind = 0 for now)
    const vBody = _vTmp1.copy(this.velocity).applyQuaternion(_qInv);
    const groundAtCg = terrain.sample(this.position.x, this.position.z);
    const aglM = Math.max(0.5, this.position.y - groundAtCg.heightM);

    // Ground effect factor (reduces induced drag & increases lift near ground)
    const hOverB = aglM / spec.wingspanM;
    const groundEffect = hOverB < 1.0 ? Math.max(0, 1 - hOverB) ** 2 : 0;

    // Optional Auto-Yaw coordination helper (active in flight; gentle on ground)
    let yawCmd = inputs.yaw;
    if (inputs.autoYaw && !this.onGround) {
      const fwdSpd = Math.max(15, -vBody.z);
      const beta = Math.atan2(vBody.x, fwdSpd);
      const autoCoord = inputs.roll * 0.22 - beta * 1.4 - this.angularVelocity.y * 0.25;
      yawCmd = Math.max(-1, Math.min(1, yawCmd + autoCoord));
    }

    _vForce.set(0, 0, 0);
    _vTorque.set(0, 0, 0);

    // 1. Aerodynamic surfaces
    // Left & right wings (aileron differential + flaps + ground effect)
    const flapCl = this.flapNormalized * spec.flapClMax;
    const flapCd = this.flapNormalized * spec.flapCdMax;
    this.accumulateSurface(
      spec.surfaces.leftWing,
      vBody,
      atm.density,
      inputs.roll, // positive roll right -> left wing +Cl
      flapCl,
      flapCd,
      groundEffect,
    );
    this.accumulateSurface(
      spec.surfaces.rightWing,
      vBody,
      atm.density,
      -inputs.roll, // positive roll right -> right wing -Cl
      flapCl,
      flapCd,
      groundEffect,
    );
    // Flap pitching moment
    const speedSq = vBody.lengthSq();
    const qDyn = 0.5 * atm.density * speedSq;
    _vTorque.x += this.flapNormalized * spec.flapPitchMoment * (qDyn / 900);

    // Horizontal tail (elevator + trim): positive pitch pull -> negative Cl at aft tail -> nose up (+tau_x)
    const elevCmd = Math.max(-1.25, Math.min(1.25, inputs.pitch + inputs.trim * 0.45));
    this.accumulateSurface(spec.surfaces.hTail, vBody, atm.density, -elevCmd, 0, 0, 0);

    // Vertical tail (rudder): positive yaw right -> negative Cl along +X at aft tail -> yaw right (-tau_y)
    this.accumulateSurface(spec.surfaces.vTail, vBody, atm.density, -yawCmd, 0, 0, 0);

    // 2. Fuselage & landing gear parasite drag
    const dragX = -0.5 * atm.density * spec.fuselageDragArea[0] * vBody.x * Math.abs(vBody.x);
    const dragY = -0.5 * atm.density * spec.fuselageDragArea[1] * vBody.y * Math.abs(vBody.y);
    const extraGearArea = spec.gearDragArea * this.gearPosition;
    const dragZ = -0.5 * atm.density * (spec.fuselageDragArea[2] + extraGearArea) * vBody.z * Math.abs(vBody.z);
    _vForce.x += dragX;
    _vForce.y += dragY;
    _vForce.z += dragZ;

    // 3. Engine & fixed-pitch propeller
    const fwdSpeed = Math.max(0, -vBody.z);
    const targetRpm = inputs.engineOn
      ? spec.engine.idleRpm +
        inputs.throttle * (spec.engine.maxRpm - spec.engine.idleRpm) * (0.88 + 0.12 * Math.min(1, fwdSpeed / 50))
      : fwdSpeed > 18
        ? Math.min(spec.engine.idleRpm * 0.8, fwdSpeed * 12) // windmilling prop
        : 0;
    this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * 3.8);

    let thrustN = 0;
    if (inputs.engineOn) {
      // Piston engine power scales roughly with density ratio (normally aspirated)
      const densityPowerFactor = Math.max(0.15, (atm.densityRatio - 0.12) / 0.88);
      // Power curve roughly cubic in RPM fraction, with minimal idle thrust
      const rpmFrac = Math.max(0, (this.rpm - spec.engine.idleRpm * 0.7) / (spec.engine.maxRpm - spec.engine.idleRpm * 0.7));
      const shaftPower = spec.engine.maxPowerW * Math.pow(rpmFrac, 1.45) * densityPowerFactor;
      const effectiveV = Math.max(14, fwdSpeed);
      thrustN = Math.min(spec.engine.maxStaticThrustN * densityPowerFactor, (shaftPower * spec.engine.propEfficiency) / effectiveV);
      // Small idle creep force when engine is idling
      if (inputs.throttle < 0.02) {
        thrustN = Math.min(thrustN, spec.massKg * 0.25);
      }
      _vForce.z -= thrustN; // Forward is -Z
      // Subtle propeller torque (left roll) & P-factor (left yaw at high power & AoA)
      const torqueRoll = thrustN * spec.engine.torqueFactor;
      _vTorque.z += torqueRoll;
      _vTorque.y += thrustN * spec.engine.torqueFactor * 0.35;
    }

    // 4. Landing gear ground contact (3-point spring-damper + steering + differential/parking brakes)
    let wheelsInContact = 0;
    if (this.gearPosition > 0.75) {
      for (const wheel of spec.gear) {
        const contactLocal = _vTmp2.set(wheel.pos[0], wheel.pos[1], wheel.pos[2]);
        const contactWorld = contactLocal.clone().applyQuaternion(this.orientation).add(this.position);
        const ground = terrain.sample(contactWorld.x, contactWorld.z);
        const penetration = ground.heightM - contactWorld.y;

        if (penetration > 0) {
          wheelsInContact++;
          const clampedPen = Math.min(penetration, wheel.travelM * 2.5);
          // Wheel velocity in world frame: v + omega_world x r_world
          const rBody = _vTmp2.set(wheel.pos[0], wheel.pos[1], wheel.pos[2]);
          const vWheelBody = new THREE.Vector3().crossVectors(this.angularVelocity, rBody).add(vBody);
          const vWheelWorld = vWheelBody.clone().applyQuaternion(this.orientation);

          const vUp = vWheelWorld.y;
          const normalForce = Math.max(0, wheel.springK * clampedPen - wheel.damperC * vUp);

          // Determine steering angle for nose wheel (positive yaw = D = steer right)
          const steerRad =
            wheel.name === 'nose' && wheel.maxSteerDeg
              ? inputs.yaw * wheel.maxSteerDeg * DEG_TO_RAD
              : 0;
          const cosS = Math.cos(steerRad);
          const sinS = Math.sin(steerRad);

          // Wheel local longitudinal (forward = -Z) and lateral (+X) speeds
          const vLon = -vWheelBody.z * cosS + vWheelBody.x * sinS;
          const vLat = vWheelBody.x * cosS + vWheelBody.z * sinS;

          // Surface rolling resistance (grass has higher rolling drag than paved runway)
          const rollMu = ground.surface === 'paved' ? wheel.rollFriction : wheel.rollFriction * 2.6;
          let brakeEffort = 0;
          if (wheel.name === 'left') {
            brakeEffort = inputs.parkingBrake
              ? 1
              : spec.differentialBrakes
                ? inputs.brakeLeft
                : Math.max(inputs.brakeLeft, inputs.brakeRight);
          } else if (wheel.name === 'right') {
            brakeEffort = inputs.parkingBrake
              ? 1
              : spec.differentialBrakes
                ? inputs.brakeRight
                : Math.max(inputs.brakeLeft, inputs.brakeRight);
          } else if (inputs.parkingBrake) {
            brakeEffort = 0.5;
          }

          // Smooth friction near zero speed to prevent jitter
          const lonSign = Math.tanh(vLon * 2.2);
          const maxLonF = normalForce * rollMu + brakeEffort * spec.maxBrakeForceN;
          const fLonWheel = -lonSign * maxLonF;

          // Lateral tire grip
          const fLatWheel = -Math.tanh(vLat * 1.8) * normalForce * wheel.latFriction;

          // Rotate wheel forces back to body frame (normal force transformed from world Up)
          const nBody = new THREE.Vector3(ground.normalX, ground.normalY, ground.normalZ)
            .applyQuaternion(_qInv)
            .multiplyScalar(normalForce);
          const fBodyWheel = new THREE.Vector3(
            fLatWheel * cosS + fLonWheel * sinS + nBody.x,
            nBody.y,
            -fLonWheel * cosS + fLatWheel * sinS + nBody.z,
          );

          _vForce.add(fBodyWheel);
          const wheelTorque = new THREE.Vector3().crossVectors(rBody, fBodyWheel);
          _vTorque.add(wheelTorque);
        }
      }
    }
    this.onGround = wheelsInContact > 0;

    // Subtle rotational damping to prevent numerical buzz at very low speeds
    _vTorque.x -= this.angularVelocity.x * 120;
    _vTorque.y -= this.angularVelocity.y * 140;
    _vTorque.z -= this.angularVelocity.z * 90;

    // Record specific (non-gravitational) body acceleration for slip ball & G-meter
    this.lastNonGravBodyAcc.copy(_vForce).divideScalar(spec.massKg);
    const rawSlip = -this.lastNonGravBodyAcc.x / (0.22 * G);
    this.smoothSlipBall += (Math.max(-1, Math.min(1, rawSlip)) - this.smoothSlipBall) * Math.min(1, dt * 8);
    const rawG = this.lastNonGravBodyAcc.y / G;
    this.smoothGLoad += (rawG - this.smoothGLoad) * Math.min(1, dt * 10);

    // 5. Integrate linear & angular motion (semi-implicit Euler at 120 Hz)
    _vWorldForce.copy(_vForce).applyQuaternion(this.orientation);
    _vWorldForce.y -= spec.massKg * G;

    this.velocity.addScaledVector(_vWorldForce, dt / spec.massKg);
    this.position.addScaledVector(this.velocity, dt);

    // Safety floor so aircraft never falls through terrain even on hard impact or gear-up belly landing
    const cgGround = terrain.sample(this.position.x, this.position.z);
    const minCgY = cgGround.heightM + 0.65;
    if (this.position.y < minCgY) {
      this.position.y = minCgY;
      if (this.velocity.y < 0) this.velocity.y = 0;
      this.velocity.x *= 1 - Math.min(0.5, dt * 2.5);
      this.velocity.z *= 1 - Math.min(0.5, dt * 2.5);
      this.onGround = true;
    }

    // Gyroscopic + principal inertia update: I * w_dot = tau - w x (I * w)
    const [ix, iy, iz] = spec.inertia;
    const wx = this.angularVelocity.x;
    const wy = this.angularVelocity.y;
    const wz = this.angularVelocity.z;
    const alphaX = (_vTorque.x - (iz - iy) * wy * wz) / ix;
    const alphaY = (_vTorque.y - (ix - iz) * wz * wx) / iy;
    const alphaZ = (_vTorque.z - (iy - ix) * wx * wy) / iz;

    this.angularVelocity.x = Math.max(-5, Math.min(5, wx + alphaX * dt));
    this.angularVelocity.y = Math.max(-5, Math.min(5, wy + alphaY * dt));
    this.angularVelocity.z = Math.max(-6, Math.min(6, wz + alphaZ * dt));

    // Integrate quaternion: q(t+dt) = q(t) * exp(0.5 * omega * dt)
    const wMag = this.angularVelocity.length();
    if (wMag > 1e-6) {
      const halfAngle = 0.5 * wMag * dt;
      const s = Math.sin(halfAngle) / wMag;
      _qDelta.set(
        this.angularVelocity.x * s,
        this.angularVelocity.y * s,
        this.angularVelocity.z * s,
        Math.cos(halfAngle),
      );
      this.orientation.multiply(_qDelta).normalize();
    }
  }

  private accumulateSurface(
    surf: AeroSurfaceSpec,
    vBody: THREE.Vector3,
    rho: number,
    controlInput: number,
    extraCl: number,
    extraCd: number,
    groundEffect: number,
  ): void {
    const r = _vTmp2.set(surf.pos[0], surf.pos[1], surf.pos[2]);
    // Local velocity of surface in body frame: vBody + omega x r
    const vx = vBody.x + (this.angularVelocity.y * r.z - this.angularVelocity.z * r.y);
    const vy = vBody.y + (this.angularVelocity.z * r.x - this.angularVelocity.x * r.z);
    const vz = vBody.z + (this.angularVelocity.x * r.y - this.angularVelocity.y * r.x);

    const speedSq = vx * vx + vy * vy + vz * vz;
    if (speedSq < 0.25) return;
    const speed = Math.sqrt(speedSq);

    const nx = surf.normal[0];
    const ny = surf.normal[1];
    const nz = surf.normal[2];

    const vNormal = vx * nx + vy * ny + vz * nz;
    const vFwd = -vz; // Nose is -Z
    const alphaRad = Math.atan2(-vNormal, Math.max(0.5, Math.abs(vFwd))) + surf.incidenceDeg * DEG_TO_RAD;
    const stallRad = surf.stallDeg * DEG_TO_RAD;

    // Smooth pre-stall linear + post-stall drop curve
    const clControl = (surf.controlCl ?? 0) * controlInput;
    let cl: number;
    const absA = Math.abs(alphaRad);
    if (absA <= stallRad) {
      cl = surf.cl0 + surf.clAlpha * alphaRad + extraCl + clControl;
      const limit = surf.clMax + extraCl;
      if (cl > limit) cl = limit;
      if (cl < -limit) cl = -limit;
    } else {
      // Smooth post-stall blend into flat-plate sin(2*alpha) lift
      const blend = Math.min(1, (absA - stallRad) / (10 * DEG_TO_RAD));
      const peakCl = Math.sign(alphaRad) * (surf.clMax + extraCl) + clControl * 0.5;
      const flatPlateCl = 1.05 * Math.sin(2 * alphaRad);
      cl = peakCl * (1 - blend) + flatPlateCl * blend;
    }

    // Ground effect increases effective lift & reduces induced drag
    cl *= 1 + 0.14 * groundEffect;
    const kInd = (1 - 0.38 * groundEffect) / (Math.PI * surf.oswald * surf.aspectRatio);
    const stallDrag = absA > stallRad ? 1.15 * Math.sin(absA - stallRad) ** 2 : 0;
    const cd = surf.cd0 + extraCd + cl * cl * kInd + stallDrag;

    const q = 0.5 * rho * speedSq * surf.area;
    const liftMag = q * cl;
    const dragMag = q * cd;

    // Drag opposes local velocity
    const invSpd = 1 / speed;
    const dx = -vx * invSpd;
    const dy = -vy * invSpd;
    const dz = -vz * invSpd;

    // Lift is perpendicular to velocity, in the plane of (velocity, surface normal)
    // lDir = normalize(n - (n·vHat)*vHat)
    const nDotV = (nx * vx + ny * vy + nz * vz) * invSpd;
    let lx = nx - nDotV * vx * invSpd;
    let ly = ny - nDotV * vy * invSpd;
    let lz = nz - nDotV * vz * invSpd;
    const lMag = Math.hypot(lx, ly, lz);
    if (lMag > 1e-4) {
      lx /= lMag;
      ly /= lMag;
      lz /= lMag;
    } else {
      lx = nx;
      ly = ny;
      lz = nz;
    }

    const fx = lx * liftMag + dx * dragMag;
    const fy = ly * liftMag + dy * dragMag;
    const fz = lz * liftMag + dz * dragMag;

    _vForce.x += fx;
    _vForce.y += fy;
    _vForce.z += fz;

    // Torque = r x F
    _vTorque.x += r.y * fz - r.z * fy;
    _vTorque.y += r.z * fx - r.x * fz;
    _vTorque.z += r.x * fy - r.y * fx;
  }

  getEyeWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    const [ex, ey, ez] = this.spec.eyeOffset;
    return out.set(ex, ey, ez).applyQuaternion(this.orientation).add(this.position);
  }

  getTelemetry(terrain: TerrainQuery, inputs: ControlInputs): AircraftTelemetry {
    const atm = sampleISA(this.position.y);
    _qInv.copy(this.orientation).invert();
    const vBody = _vTmp1.copy(this.velocity).applyQuaternion(_qInv);

    const tasMps = this.velocity.length();
    const iasMps = tasToIas(tasMps, atm.density);
    const gsMps = Math.hypot(this.velocity.x, this.velocity.z);

    _forward.set(0, 0, -1).applyQuaternion(this.orientation);
    _right.set(1, 0, 0).applyQuaternion(this.orientation);
    _up.set(0, 1, 0).applyQuaternion(this.orientation);

    const headingDeg = ((Math.atan2(_forward.x, -_forward.z) * RAD_TO_DEG) + 360) % 360;
    const pitchDeg = Math.asin(Math.max(-1, Math.min(1, _forward.y))) * RAD_TO_DEG;
    const rollDeg = Math.atan2(-_right.y, _up.y) * RAD_TO_DEG;

    const fwdSpd = Math.max(0.5, -vBody.z);
    const aoaRad = Math.atan2(-vBody.y, fwdSpd);
    const betaRad = Math.atan2(vBody.x, fwdSpd);

    const groundH = terrain.sample(this.position.x, this.position.z).heightM;
    const aglM = Math.max(0, this.position.y - groundH);

    // World yaw rate (deg/s, positive = turning right)
    const omegaWorld = _vTmp2.copy(this.angularVelocity).applyQuaternion(this.orientation);
    const turnRateDegS = -omegaWorld.y * RAD_TO_DEG;

    const maxFlap = this.spec.flapDetentsDeg[this.spec.flapDetentsDeg.length - 1] || 0;
    const iasKt = iasMps * MPS_TO_KT;
    const stallWarning =
      !this.onGround &&
      (aoaRad * RAD_TO_DEG > this.spec.surfaces.leftWing.stallDeg - 2.5 ||
        iasKt < this.spec.speedsKt.vs0 + (1 - this.flapNormalized) * (this.spec.speedsKt.vs1 - this.spec.speedsKt.vs0) + 2);

    // Flight path vector relative to nose in body frame
    const fpvPitchRad = tasMps > 5 ? Math.atan2(vBody.y, Math.max(1, -vBody.z)) : 0;
    const fpvYawRad = tasMps > 5 ? Math.atan2(vBody.x, Math.max(1, -vBody.z)) : 0;

    return {
      iasKt,
      tasKt: tasMps * MPS_TO_KT,
      gsKt: gsMps * MPS_TO_KT,
      altitudeFt: this.position.y * M_TO_FT,
      aglFt: aglM * M_TO_FT,
      vsiFpm: this.velocity.y * MPS_TO_FPM,
      headingDeg,
      pitchDeg,
      rollDeg,
      aoaDeg: aoaRad * RAD_TO_DEG,
      betaDeg: betaRad * RAD_TO_DEG,
      slipBall: this.smoothSlipBall,
      turnRateDegS,
      rpm: this.rpm,
      engineOn: inputs.engineOn,
      flapDeg: this.flapNormalized * maxFlap,
      gearPos: this.gearPosition,
      onGround: this.onGround,
      stallWarning,
      gLoad: this.smoothGLoad,
      fpvPitchRad,
      fpvYawRad,
    };
  }
}
