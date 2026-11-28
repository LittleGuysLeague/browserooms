import * as THREE from "three";
import { ImprovedNoise } from "three/addons/math/ImprovedNoise.js";
import { movePlayer, type Collider } from "./collision";

/** Fixed Reactive camera motion. `tension` blends between the calm and tense ends of each range. */
const WALK_CALM = { bob: 0.004, sway: 0.002, rotation: 0.0015, noise: 0.0008, inertia: 0.2 };
const WALK_TENSE = { bob: 0.031, sway: 0.021, rotation: 0.012, noise: 0.014, inertia: 1.3 };
const STAND_CALM = { breath: 0.004, drift: 0.0015, frequency: 0.28 };
const STAND_TENSE = { breath: 0.009, drift: 0.014, frequency: 0.8 };

export class CameraMotion {
  readonly walking = "reactive";
  readonly standing = "reactive";
  private noise = new ImprovedNoise();
  private time = 0;
  private noiseTime = 0;
  private blend = 0;
  private pace = 0;
  private gait = 0;
  private speed = 0;
  private previousYaw: number | null = null;
  private offset = new THREE.Vector3();
  private angles = new THREE.Vector3();
  private targetOffset = new THREE.Vector3();
  private targetAngles = new THREE.Vector3();
  private euler = new THREE.Euler(0, 0, 0, "YXZ");
  private rotation = new THREE.Quaternion();
  private basePosition = new THREE.Vector3();
  private baseRotation = new THREE.Quaternion();
  private worldOffset = new THREE.Vector3();
  private applied = false;
  private renderedPosition = new THREE.Vector3();
  private tension = 0;

  // The second parameter is ignored. It is kept optional only so existing calls
  // like `new CameraMotion(camera, reducedMotion)` still compile.
  constructor(private camera: THREE.PerspectiveCamera, _reducedMotion?: boolean) {}

  update(seconds: number, speed: number, phase: number, steps: number, enabled: boolean, tension = 0) {
    const dt = Math.max(0.001, Math.min(seconds, 0.1));
    const yaw = this.camera.rotation.y;
    const yawChange = this.previousYaw === null ? 0 : Math.atan2(Math.sin(yaw - this.previousYaw), Math.cos(yaw - this.previousYaw));
    this.previousYaw = yaw;
    if (!enabled) { this.reset(); return; }
    this.tension = THREE.MathUtils.clamp(tension, 0, 1);
    this.time += dt;
    const moving = speed > 0.22;
    this.blend = THREE.MathUtils.damp(this.blend, moving ? 1 : 0, moving ? 9 : 6, dt);
    this.pace = THREE.MathUtils.damp(this.pace, Math.min(speed / 2.15, 1.45), 8, dt);
    if (moving) this.gait = (steps + phase) * Math.PI;
    const acceleration = THREE.MathUtils.clamp((speed - this.speed) / dt, -6, 6);
    this.speed = speed;

    // Reactive: both motions interpolate between their calm and tense settings.
    const lerp = THREE.MathUtils.lerp;
    const walk = {
      bob: lerp(WALK_CALM.bob, WALK_TENSE.bob, this.tension),
      sway: lerp(WALK_CALM.sway, WALK_TENSE.sway, this.tension),
      rotation: lerp(WALK_CALM.rotation, WALK_TENSE.rotation, this.tension),
      noise: lerp(WALK_CALM.noise, WALK_TENSE.noise, this.tension),
      inertia: lerp(WALK_CALM.inertia, WALK_TENSE.inertia, this.tension),
    };
    const stand = {
      breath: lerp(STAND_CALM.breath, STAND_TENSE.breath, this.tension),
      drift: lerp(STAND_CALM.drift, STAND_TENSE.drift, this.tension),
      frequency: lerp(STAND_CALM.frequency, STAND_TENSE.frequency, this.tension),
    };

    const stride = Math.sin(this.gait);
    const wave = Math.cos(this.gait * 2);
    const abrupt = this.tension * 0.55;
    const impact = -(wave * (1 - abrupt) + (2 * Math.pow((wave + 1) / 2, 3) - 0.625) * abrupt);
    const weight = this.blend * this.pace;
    const idle = 1 - this.blend;
    const breath = Math.sin(this.time * Math.PI * 2 * 0.24);
    this.noiseTime += dt * (0.55 * this.blend + stand.frequency * idle);
    const t = this.noiseTime;
    const nx = this.noise.noise(t, 1.7, 9.2) + 0.18 * this.noise.noise(t * 3.1, 8.3, 2.4);
    const ny = this.noise.noise(4.1, t, 6.8);
    const nz = this.noise.noise(7.9, 3.2, t);
    const drift = walk.noise * weight + stand.drift * idle;

    this.targetOffset.set(
      walk.sway * stride * weight + nx * drift * 0.45,
      walk.bob * impact * weight + stand.breath * breath * idle + ny * drift * 0.35,
      Math.sin(this.gait * 2) * walk.bob * 0.18 * weight,
    );

    const zoomDamping = 1 / Math.pow(this.camera.zoom, 0.7);
    this.targetAngles.set(
      walk.rotation * impact * weight + ny * drift + stand.breath * breath * 0.3 * idle - acceleration * walk.inertia * 0.001,
      nx * drift + walk.rotation * stride * weight * 0.22,
      -walk.rotation * stride * weight * 0.7 + nz * drift * 0.5 - THREE.MathUtils.clamp(yawChange / dt, -2, 2) * walk.inertia * this.blend * 0.004,
    ).multiplyScalar(zoomDamping);

    this.targetOffset.multiplyScalar(1 / Math.pow(this.camera.zoom, 0.25));
    const smoothing = 1 - Math.exp(-14 * dt);
    this.offset.lerp(this.targetOffset, smoothing);
    this.angles.lerp(this.targetAngles, smoothing);
    if (this.offset.lengthSq() < 1e-12) this.offset.set(0, 0, 0);
    if (this.angles.lengthSq() < 1e-12) this.angles.set(0, 0, 0);
  }

  apply(colliders: Collider[]) {
    this.basePosition.copy(this.camera.position);
    this.baseRotation.copy(this.camera.quaternion);
    this.worldOffset.copy(this.offset).applyQuaternion(this.baseRotation);
    const safe = movePlayer(this.basePosition, this.worldOffset.x, this.worldOffset.z, colliders);
    this.camera.position.set(safe.x, this.basePosition.y + this.worldOffset.y, safe.z);
    this.euler.set(this.angles.x, this.angles.y, this.angles.z, "YXZ");
    this.camera.quaternion.multiply(this.rotation.setFromEuler(this.euler));
    this.camera.updateMatrixWorld();
    this.renderedPosition.copy(this.camera.position);
    this.applied = true;
  }

  restore() {
    if (!this.applied) return;
    this.camera.position.copy(this.basePosition);
    this.camera.quaternion.copy(this.baseRotation);
    this.camera.updateMatrixWorld();
    this.applied = false;
  }

  reset() {
    this.restore();
    this.blend = 0; this.pace = 0; this.speed = 0; this.gait = 0;
    this.tension = 0;
    this.previousYaw = null;
    this.offset.set(0, 0, 0); this.angles.set(0, 0, 0);
  }

  get diagnostics() {
    return { walking: this.walking, standing: this.standing, moving: this.speed > 0.22, tension: this.tension,
      blend: this.blend, offset: this.offset.toArray(), rotation: this.angles.toArray(), renderedPosition: this.renderedPosition.toArray() };
  }
}
