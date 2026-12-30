import * as THREE from 'three';
import type { TerrainQuery } from '../physics/terrainQuery';

const BEAM_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const BEAM_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  void main() {
    // vUv.y = 1 near aircraft lamp, 0 at far tip of cone
    float nearFade = smoothstep(1.0, 0.86, vUv.y);
    float farFade = pow(clamp(vUv.y, 0.0, 1.0), 1.85);
    vec3 viewDir = normalize(-vViewPos);
    float edgeSoft = pow(abs(dot(normalize(vNormalView), viewDir)), 1.75);
    float alpha = nearFade * farFade * edgeSoft * uOpacity;
    if (alpha <= 0.002) discard;
    gl_FragColor = vec4(uColor * alpha, alpha);
  }
`;

/** Create a soft elongated headlight ground-projection footprint texture (zero hard edges) */
function makeGroundBeamTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  const img = g.createImageData(w, h);

  for (let y = 0; y < h; y++) {
    // v = 0 at far forward end, v = 1 at near aircraft end
    const v = y / (h - 1);
    const distNorm = 1 - v; // 0 near aircraft, 1 at far tip
    // Beam widens smoothly with forward distance
    const halfWidth = 0.16 + distNorm * 0.34;
    // Longitudinal envelope: soft onset near nose, bright near-mid field, gentle decay forward
    const onset = Math.min(1, distNorm / 0.11);
    const smoothOnset = onset * onset * (3 - 2 * onset);
    const decay = Math.pow(Math.max(0, 1 - distNorm), 1.45);
    const longGain = smoothOnset * decay;

    for (let x = 0; x < w; x++) {
      const u = (x / (w - 1)) * 2 - 1; // -1..+1 lateral
      const rLat = Math.abs(u) / halfWidth;
      const idx = (y * w + x) * 4;
      if (rLat >= 1.25 || longGain <= 0.001) {
        img.data[idx + 3] = 0;
        continue;
      }
      // Dual-lobe hint near aircraft merging into a single smooth forward scatter cone
      const lobeSep = 0.22 * (1 - distNorm * 0.7);
      const dL = (u + lobeSep * halfWidth) / (halfWidth * 0.85);
      const dR = (u - lobeSep * halfWidth) / (halfWidth * 0.85);
      const latProfile =
        0.55 * Math.exp(-dL * dL * 2.2) +
        0.55 * Math.exp(-dR * dR * 2.2);
      const edgeMask = Math.max(0, 1 - Math.pow(Math.min(1, Math.abs(u)), 4));
      const a = Math.min(1, longGain * latProfile * edgeMask);
      img.data[idx] = 255;
      img.data[idx + 1] = 247;
      img.data[idx + 2] = 228;
      img.data[idx + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Aircraft landing lights system:
 * - Real 3D SpotLight illuminating nearby runway buildings, terminals, trees, and terrain ahead
 * - Soft elongated additive ground beam pool that smoothly sweeps across runways & taxiways on ground/final
 * - Subtle dual forward atmospheric scatter cones ("rozptyl lehce dopředu")
 */
export class LandingLightsSystem {
  readonly group = new THREE.Group();

  private readonly spot: THREE.SpotLight;
  private readonly spotTarget = new THREE.Object3D();
  private readonly groundMesh: THREE.Mesh;
  private readonly groundMat: THREE.MeshBasicMaterial;
  private readonly beamGroup = new THREE.Group();
  private readonly beamMat: THREE.ShaderMaterial;
  private readonly leftBeam: THREE.Mesh;
  private readonly rightBeam: THREE.Mesh;

  private readonly fwd = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly beamDir = new THREE.Vector3();
  private readonly lampOrigin = new THREE.Vector3();

  private lateralOffsetM = 1.6;

  constructor() {
    // 1. 3D SpotLight for nearby geometry (terminals, hangars, windsocks, terrain vertices)
    this.spot = new THREE.SpotLight('#fff5de', 0, 340, Math.PI * 0.24, 0.78, 1.2);
    this.spot.castShadow = false;
    this.spot.target = this.spotTarget;
    this.group.add(this.spot);
    this.group.add(this.spotTarget);

    // 2. Elongated ground-projected beam pool (works smoothly across huge runway quads)
    const groundGeo = new THREE.PlaneGeometry(1, 1);
    groundGeo.rotateX(-Math.PI / 2);
    this.groundMat = new THREE.MeshBasicMaterial({
      map: makeGroundBeamTexture(),
      color: '#fff6e0',
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -13,
      polygonOffsetUnits: -13,
    });
    this.groundMesh = new THREE.Mesh(groundGeo, this.groundMat);
    this.groundMesh.renderOrder = 10;
    this.groundMesh.frustumCulled = false;
    this.group.add(this.groundMesh);

    // 3. Subtle dual forward atmospheric volumetric scatter cones
    const beamLen = 78;
    const beamGeo = new THREE.CylinderGeometry(0.45, 10.5, beamLen, 16, 1, true);
    // Cylinder default is along Y with top at +len/2 (uv.y=1) and bottom at -len/2 (uv.y=0).
    // Rotate +PI/2 around X so top (narrow lamp end, uv.y=1) is at z = +len/2 and wide tip (uv.y=0) is at z = -len/2,
    // then shift so lamp end starts at z = 0 and extends forward to z = -beamLen.
    beamGeo.rotateX(Math.PI / 2);
    beamGeo.translate(0, 0, -beamLen * 0.5);

    this.beamMat = new THREE.ShaderMaterial({
      vertexShader: BEAM_VERT,
      fragmentShader: BEAM_FRAG,
      uniforms: {
        uColor: { value: new THREE.Color('#fff5dd') },
        uOpacity: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    this.leftBeam = new THREE.Mesh(beamGeo, this.beamMat);
    this.rightBeam = new THREE.Mesh(beamGeo, this.beamMat);
    this.leftBeam.renderOrder = 11;
    this.rightBeam.renderOrder = 11;
    this.leftBeam.frustumCulled = false;
    this.rightBeam.frustumCulled = false;
    this.beamGroup.add(this.leftBeam, this.rightBeam);
    this.group.add(this.beamGroup);

    this.setAircraftScale(false);
    this.group.visible = false;
  }

  /** Adjust lamp lateral spacing to match GA vs airliner/business jet wingspan */
  setAircraftScale(isLargeJet: boolean): void {
    this.lateralOffsetM = isLargeJet ? 2.8 : 1.45;
    const yOff = isLargeJet ? -1.85 : -1.1;
    const zOff = isLargeJet ? -4.2 : -2.6;
    this.leftBeam.position.set(-this.lateralOffsetM, yOff, zOff);
    this.rightBeam.position.set(this.lateralOffsetM, yOff, zOff);
    // Slight downward & slight toe-in convergence for realistic forward beam overlap
    this.leftBeam.rotation.set(-0.065, -0.025, 0);
    this.rightBeam.rotation.set(-0.065, 0.025, 0);
  }

  update(
    enabled: boolean,
    eyePos: THREE.Vector3,
    orientation: THREE.Quaternion,
    aglM: number,
    nightFactor: number,
    fogDensity: number,
    terrain: TerrainQuery,
  ): void {
    if (!enabled) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;

    this.fwd.set(0, 0, -1).applyQuaternion(orientation).normalize();
    this.up.set(0, 1, 0).applyQuaternion(orientation).normalize();
    this.right.set(1, 0, 0).applyQuaternion(orientation).normalize();

    // Lamp origin slightly below cockpit nose
    this.lampOrigin
      .copy(eyePos)
      .addScaledVector(this.up, -1.35)
      .addScaledVector(this.fwd, 1.4);

    // Slight downward aim (-4.5 deg)
    this.beamDir
      .copy(this.fwd)
      .addScaledVector(this.up, -0.075)
      .normalize();

    // Night & haze boost (still faintly visible in daytime overcast/haze, crisp & warm at dusk/night)
    const nf = Math.max(0, Math.min(1, nightFactor));
    const hazeBoost = Math.min(1, fogDensity * 1800);
    const darkStrength = 0.14 + 0.86 * Math.pow(nf, 0.72);

    // 1. Update 3D SpotLight
    this.spot.position.copy(this.lampOrigin);
    this.spotTarget.position.copy(this.lampOrigin).addScaledVector(this.beamDir, 120);
    this.spotTarget.updateMatrixWorld();
    this.spot.intensity = (2.6 + 6.4 * nf) * (aglM < 220 ? 1 : 0.4);

    // 2. Update subtle forward volumetric scatter cones
    this.beamGroup.position.copy(eyePos);
    this.beamGroup.quaternion.copy(orientation);
    const beamOpacity = (0.012 + 0.068 * nf) * (1 + hazeBoost * 0.85);
    this.beamMat.uniforms.uOpacity.value = beamOpacity;
    this.beamGroup.visible = beamOpacity > 0.008;

    // 3. Update ground-projected runway/taxiway light pool
    const horizLen = Math.hypot(this.fwd.x, this.fwd.z);
    if (aglM > 175 || horizLen < 0.25 || this.beamDir.y > 0.14) {
      this.groundMesh.visible = false;
      return;
    }

    const hx = this.fwd.x / horizLen;
    const hz = this.fwd.z / horizLen;
    const headingYaw = Math.atan2(-hx, -hz);

    // Distance along ground where the beam center hits
    const downSlope = Math.max(0.085, -this.beamDir.y + 0.055);
    const nearStart = aglM < 8 ? 6 : Math.min(110, aglM / downSlope * 0.42);
    const beamLength = Math.min(245, 175 + aglM * 0.65);
    const beamWidth = Math.min(82, 46 + aglM * 0.32);
    const centerDist = nearStart + beamLength * 0.5;

    const gx = eyePos.x + hx * centerDist;
    const gz = eyePos.z + hz * centerDist;
    // Sample ground elevation at near & center points so pool stays flush on runway/terrain
    const nearY = terrain.sample(eyePos.x + hx * (nearStart + 18), eyePos.z + hz * (nearStart + 18)).heightM;
    const midY = terrain.sample(gx, gz).heightM;
    const groundY = Math.max(nearY, midY) + 1.24;

    // Smooth fade with altitude & nose-up pitch
    const altFade = 1 / (1 + Math.pow(Math.max(0, aglM - 2) / 36, 2));
    const pitchFade = Math.max(0, Math.min(1, (0.14 - this.beamDir.y) / 0.16));
    const groundAlpha = 0.52 * darkStrength * altFade * pitchFade;

    if (groundAlpha < 0.01) {
      this.groundMesh.visible = false;
      return;
    }

    this.groundMesh.visible = true;
    this.groundMesh.position.set(gx, groundY, gz);
    this.groundMesh.rotation.set(0, headingYaw, 0);
    this.groundMesh.scale.set(beamWidth, 1, beamLength);
    this.groundMat.opacity = groundAlpha;
  }
}
