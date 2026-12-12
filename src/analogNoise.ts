import { Mesh, PlaneGeometry, ShaderMaterial } from 'three';

/** Receiver noise over the camera feed. A single transparent draw before the
 * OSD, with no copy of the scene or CPU-generated textures. */
export class AnalogNoise extends Mesh<PlaneGeometry, ShaderMaterial> {
  constructor() {
    super(new PlaneGeometry(2, 2), new ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: {
        amount: { value: 0 }, field: { value: 0 }, roll: { value: 0 },
        aspect: { value: 1 }, stereo: { value: false },
      },
      vertexShader: /* glsl */ `
        uniform bool stereo;
        uniform float aspect;
        varying vec2 signalPos;

        void main() {
          // Sample the same angular pattern in both eyes, accounting for
          // asymmetric headset projections. The goggles share one mono feed.
          vec2 p = position.xy * vec2(aspect, 1.);
          if (stereo) {
            p = (position.xy + projectionMatrix[2].xy)
              / vec2(projectionMatrix[0].x, projectionMatrix[1].y);
          }
          signalPos = p * .5 + .5;
          gl_Position = vec4(position.xy, 0., 1.);
        }`,
      fragmentShader: /* glsl */ `
        uniform float amount, field, roll;
        varying vec2 signalPos;

        float noiseAt(vec2 cell) {
          vec3 p = fract(vec3(cell, field) * vec3(.1031, .11369, .13787));
          p += dot(p, p.yzx + 19.19);
          return fract((p.x + p.y) * p.z);
        }

        void main() {
          // Fixed signal resolution, independent of the WebGL pixel ratio.
          vec2 cell = floor(signalPos * vec2(540., 480.));
          float grain = noiseAt(cell) * 2. - 1.;
          float row = noiseAt(vec2(-91., cell.y));
          float streak = noiseAt(vec2(floor(cell.x / 8.) + 117., cell.y));

          // Sporadic bad lines and a slowly rolling patch of poor reception.
          // Strong interference breaks up into short, slightly tinted dashes.
          float band = 1. - smoothstep(.0, .062, abs(fract(signalPos.y + roll) - .5));
          float loss = amount * amount * (.48 * band * row + .85 * smoothstep(.977, 1., row));
          float value = amount * (.24 * grain + .07 * (row - .5))
                      + loss * (.5 * grain + 1.1 * (streak - .5));
          vec3 snow = vec3(step(0., value));
          vec3 tint = mix(vec3(.16, .83, .94), vec3(1., .37, .63), step(.5, streak));
          gl_FragColor = vec4(mix(snow, tint, .42 * loss), min(.82, abs(value)));
        }`,
    }));
    this.frustumCulled = false;
    this.renderOrder = 999; // below the headset OSD
    this.visible = false;
  }

  update(strength: number, simTime: number, aspect: number, stereo: boolean): void {
    this.visible = strength > 0;
    if (!this.visible) return;
    const u = this.material.uniforms;
    u.amount.value = strength;
    // Freeze on pause and keep the hash inputs small throughout long flights.
    u.field.value = Math.floor(simTime * 60) % 4096;
    u.roll.value = (simTime * .13 + .32) % 1;
    u.aspect.value = aspect;
    u.stereo.value = stereo;
  }
}
