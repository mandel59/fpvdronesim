import * as THREE from 'three';
import type { Course } from './courses';
import type { SceneryItem } from './scenery';
import { EARTH_RADIUS, horizonDip, noiseField, QUAY_Z, Terrain } from './terrain';
import { seededRng } from './rng';
import { paintStreets } from './streets';

/** R: broad cloud cover and mottling, G: fine detail, B: grit. One tile shared by
 * sky, ground and sea. No per-pixel noise loops or reflection render targets. */
function weatherTile() {
  const size = 256, noise = noiseField(427), rnd = seededRng(701);
  const pixels = new Uint8Array(size * size * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    const x = (i / 4 % size) / size, z = Math.floor(i / 4 / size) / size;
    let sum = 0;
    for (let k = 4; k <= 128; k *= 2) sum += noise(x * k, z * k, k) * 2 / k;
    pixels[i] = sum * 255;
    pixels[i + 1] = 160 * noise(64 * x, 64 * z, 64) + 95 * rnd();
    pixels[i + 2] = rnd() * 255;
    pixels[i + 3] = 255;
  }
  const tile = new THREE.DataTexture(pixels, size, size);
  tile.generateMipmaps = true;
  tile.magFilter = THREE.LinearFilter;
  tile.minFilter = THREE.LinearMipmapLinearFilter;
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.needsUpdate = true;
  return tile;
}

/** A site-scale albedo map. Contact darkening beneath solids keeps them rooted
 * even with shadow maps disabled. The flight line follows the demo's smooth bends. */
function siteMap(course: Course, items: SceneryItem[], rocks?: THREE.BufferGeometry) {
  const c = document.createElement('canvas');
  c.width = c.height = course.scenery === 'city' ? 2048 : 1024;
  const ctx = c.getContext('2d')!;
  ctx.scale(c.width / 400, c.width / 400);
  ctx.translate(200, 200);
  ctx.fillStyle = 'white';
  ctx.fillRect(-200, -200, 400, 400);
  const meadow = course.scenery === 'meadow';
  if (meadow) {
    ctx.fillStyle = '#cad7bd';
    ctx.fillRect(-165, -132, 326, 240);
    for (let x = -165; x < 156; x += 12) {
      ctx.fillStyle = 'rgba(55,115,65,.08)';
      ctx.fillRect(x, -132, 6, 240);
    }
  }
  for (const item of items) {
    if (item.y0 > 0 || item.mat === 'post' || item.mat === 'rock') continue;
    ctx.save();
    ctx.translate(item.x, item.z);
    if (item.kind === 'box') ctx.rotate(-item.yaw);
    for (const r of [3, 1.5, 0.6]) {
      ctx.fillStyle = r === 3 ? '#592e1814' : '#40242127';
      if (item.kind === 'box') ctx.fillRect(-item.w / 2 - r, -item.d / 2 - r, item.w + 2 * r, item.d + 2 * r);
      else {
        ctx.beginPath();
        ctx.arc(0, 0, item.r + r, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
    ctx.restore();
  }
  if (rocks) {
    // Bake a little occlusion into the sand along the actual cliff feet.
    const p = rocks.attributes.position, indices = rocks.index!.array;
    ctx.beginPath();
    for (let i = 0; i < indices.length; i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = indices[i + j], b = indices[i + (j + 1) % 3];
        if (p.getY(a) > .05 || p.getY(b) > .05) continue;
        ctx.moveTo(p.getX(a), p.getZ(a));
        ctx.lineTo(p.getX(b), p.getZ(b));
      }
    }
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#7836191f';
    for (const width of [7, 4, 2, 1]) {
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
  if (course.scenery === 'city') paintStreets(ctx);
  else if (course.scenery !== 'stream') paintCourseLine(ctx, course);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function paintCourseLine(ctx: CanvasRenderingContext2D, course: Course) {
  const factory = course.scenery === 'factory', meadow = course.scenery === 'meadow';
  const curve = racingLine(course);
  ctx.beginPath();
  for (const p of curve.getPoints(360)) ctx.lineTo(p.x, p.z);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = factory ? '#18293618' : '#fffbd135';
  ctx.lineWidth = 9;
  ctx.stroke();
  ctx.strokeStyle = factory ? '#18293617' : meadow ? '#fff5b976' : '#fff4c632';
  ctx.lineWidth = 5.5;
  ctx.stroke();
}

export function racingLine(course: Course) {
  return new THREE.CatmullRomCurve3(course.gates.map((g) => new THREE.Vector3(g.x, g.bottom, g.z)), true, 'catmullrom');
}

// Both shaders use the same spherical background. A ray below the tangent hits
// the planet at t = h(2R+h) / ((R+h)(-ray.y + sqrt(ray.y² - dip²))).
// The rationalised near root avoids subtracting two Earth-sized quantities.
// Keep this outside the perspective depth range so the 2 cm near plane still works.
const atmosphere = /* glsl */ `
  uniform float dip, height;
  uniform vec3 haze, farLand, solar;
  uniform sampler2D weather;
  #ifdef HARBOR
  // The straight working quay gives way to small coves and distant headlands.
  float shoreline(float x) {
    float span = abs(x);
    return ${QUAY_Z.toFixed(1)} + smoothstep(150., 670., span) *
      (87. + 91.*sin(.008*x) + 24.*cos(.023*x) + 12.*sin(.043*x))
      + smoothstep(1350., 7500., span) * span * (.18*sin(.0013*x) + .11*cos(.00049*x));
  }
  #endif
  vec3 planet(vec3 ray) {
    float root = sqrt(max(0., ray.y * ray.y - dip * dip));
    float r = ${EARTH_RADIUS.toFixed(1)};
    float t = height * ((2. * r + height) / (r + height)) / max(1e-6, -ray.y + root);
    vec2 p = cameraPosition.xz + ray.xz * t;
    vec3 hills = texture2D(weather, p / 21700.).rgb;
    float mottle = texture2D(weather, p / 6300.).r;
    vec3 land = farLand * (.28 + .78 * mottle + .48 * hills.r + .24 * hills.g);
    // Broad lowlands and small channels beyond the detailed terrain.
    float floodplain = smoothstep(.28, .61, hills.r + .17 * mottle);
    land *= mix(vec3(.47,.76,.84), vec3(1.26,1.,.87), floodplain);
    float river = abs(hills.r + .15 * mottle - .47);
    land = mix(vec3(.048,.18,.25), land, smoothstep(.004,.027, river));
    #ifdef NIGHT
      land = farLand * (.4 + hills.g) + vec3(.25,.12,.06) * smoothstep(.72,.91,hills.b);
    #endif
    #ifdef HARBOR
      float shore = p.y - shoreline(p.x);
      land = mix(land, vec3(.046,.21,.29), smoothstep(-20., 70., shore));
    #endif
    return mix(land, haze, .32 + .56 * smoothstep(1800., 32000. + 3. * height, t));
  }
`;

export function addLandscape(
  root: THREE.Group,
  course: Course,
  items: SceneryItem[],
  terrain: Terrain,
  solar: THREE.Vector3,
  rocks?: THREE.BufferGeometry,
) {
  const desert = course.scenery === 'canyon', coast = course.scenery === 'factory';
  const night = course.scenery === 'city', stream = course.scenery === 'stream';
  const weather = weatherTile();
  const uniforms = {
    weather: { value: weather },
    padCenter: { value: new THREE.Vector2(course.start.x, course.start.z) },
    solar: { value: solar },
    height: { value: 0 },
    dip: { value: 0 },
    haze: { value: new THREE.Color(night ? 0x644977 : stream ? 0xffeed4 : desert ? 0xffd6af : 0xc3e0f4) },
    farLand: { value: new THREE.Color(night ? 0x161932 : desert ? 0xc4815d : 0x59735f) },
    zenith: { value: new THREE.Color(night ? 0x050c27 : stream ? 0x529cbd : desert ? 0x3878ac : coast ? 0x236798 : 0x246cc0) },
    time: { value: 0 },
  };
  const defines = night ? { NIGHT: 1 } : stream ? { STREAM: 1 } : coast ? { HARBOR: 1 } : {};
  const sky = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.ShaderMaterial({
      uniforms,
      defines,
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: /* glsl */ `
      varying vec3 sight;
      void main() {
        sight = position;
        gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.)).xyww;
      }`,
      fragmentShader: /* glsl */ `
      varying vec3 sight;
      uniform vec3 zenith;
      ${atmosphere}
      void main() {
        vec3 d = normalize(sight);
        float up = d.y + dip;
        float edge = max(fwidth(up), 0.0001);
        vec3 color;
        if (up < -edge) {
          color = planet(d);
        } else {
          float mu = max(dot(d, solar), 0.);
          #ifdef NIGHT
          color = mix(zenith, haze, exp(-6. * max(up,0.)));
          vec2 stars = d.xz / (.38 + max(0., d.y)) * 1.35;
          float star = texture2D(weather, stars).b;
          color += smoothstep(.91,1.,star) * smoothstep(.08,.45,up) * .72;
          color += vec3(.54,.72,1.) * (.17 * pow(mu, 54.) + .52 * pow(mu, 920.) + smoothstep(.99955,.99968,mu));
          #else
          color = mix(haze, zenith, 1. - exp(-3.4 * max(up,0.)));
          color += vec3(1.,.8,.53) * (.22 * pow(mu, 9.) + .5 * pow(mu, 110.) + 3. * smoothstep(.99988, .99998, mu));
          vec2 cloud = d.xz / max(.05, d.y + .08) * .32 + cameraPosition.xz / 4800.;
          float n = texture2D(weather, cloud).r + .19 * texture2D(weather, cloud * 3.8).r;
          float coverage = smoothstep(.57, .78, n) * smoothstep(.03, .22, d.y);
          color = mix(color, mix(vec3(.62,.72,.8), vec3(1.,.98,.94), smoothstep(.53,.8,n)), coverage * .92);
          #endif
          if (up < edge) color = mix(planet(d),color,smoothstep(-edge, edge, up));
        }
        gl_FragColor = vec4(color, 1.);
        #include <colorspace_fragment>
      }`,
    }),
  );
  sky.frustumCulled = false;
  sky.renderOrder = 20; // shade only pixels left uncovered by opaque scenery
  sky.material.addEventListener('dispose', () => weather.dispose());
  root.add(sky);

  const ground = new THREE.MeshLambertMaterial({ vertexColors: true, map: siteMap(course, items, rocks) });
  ground.defines = { ...ground.defines, [course.surface.toUpperCase()]: 1, ...defines };
  ground.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    const channel = stream ? 'varying vec3 channel;\n' : '';
    shader.vertexShader = channel + (stream ? 'attribute vec3 river;\n' : '') + 'varying vec3 site;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
      #include <begin_vertex>
      site = position;
      #ifdef STREAM
        channel = river;
      #endif
    `,
    );
    shader.fragmentShader = channel + atmosphere + '\nvarying vec3 site; uniform float time; uniform vec2 padCenter;\n' + shader.fragmentShader
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        vec2 p = site.xz;
        vec3 grain = texture2D(weather, p / 7.).rgb;
        vec3 broad = texture2D(weather, p / 93.).rgb;
        float detail = .63 + broad.r * .43 + grain.g * .18 + grain.b * .14;
        #ifdef GRASS
          detail += .54 * (grain.b - .5);
          diffuseColor.rgb *= mix(vec3(.75,.93,.95), vec3(1.2,1.,.83), broad.g);
        #endif
        #ifdef NIGHT
          // The site atlas stores lamp pools and road paint. Project a second
          // sample towards the eye to stretch the light across the wet asphalt.
          vec2 viewDir = normalize(cameraPosition.xz - p + .0001);
          vec2 reflected = p - viewDir * (4. + 8. * broad.r) + (grain.rg - .5) * vec2(1.2,2.);
          // Sample a coarse mip so lane paint cannot cast a second, displaced stripe.
          vec3 glow = texture2D(map, reflected * vec2(.0025,-.0025) + .5, 4.).rgb;
          float sheen = pow(1. - abs(normalize(cameraPosition-site).y), 3.);
          float wet = smoothstep(.18,.75,broad.r + .3*grain.r);
          float blockFade = 1. - smoothstep(158.,198.,max(abs(p.x),abs(p.y)));
          vec3 asphalt = sampledDiffuseColor.rgb * (.39+.32*grain.g);
          vec3 reflections = min(glow, vec3(.26)) * (.12 + .69 * sheen * wet) * grain.g;
          totalEmissiveRadiance += mix(vec3(.009,.012,.025),asphalt + reflections,blockFade);
        #endif
        #ifdef STREAM
          float bank = channel.y - abs(channel.x) + 4. * (broad.r - .5) + .85 * (grain.r - .5);
          float riverMask = smoothstep(-.16,.16,bank) * (1. - smoothstep(.02,.4,site.y));
          vec3 gravel = mix(vec3(.13,.12,.095), vec3(.53,.51,.425), grain.g);
          float stoneBank = smoothstep(-7.,-1.,bank + 3.*broad.g) * (1. - smoothstep(.1,1.,site.y));
          // Road width, cut banks and gate feet all use the same graded surface.
          float path = 1. - smoothstep(3.05,4.,channel.z + (grain.r-.5)*.56 + (broad.g-.5)*.28);
          float rut = 1. - smoothstep(.17,.39,abs(channel.z - 1.38));
          vec3 soil = mix(vec3(.043,.103,.044),vec3(.23,.18,.056),smoothstep(.3,.7,broad.r+.18*grain.g));
          soil = mix(soil, gravel*vec3(.92,.76,.63)*(.92-.25*rut),path);
          float leaves = smoothstep(.72,.87,grain.b) * smoothstep(.37,.66,broad.g) * (1.-.84*path);
          soil = mix(soil,vec3(.69,.19,.015),leaves);
          float cliff = smoothstep(4.,12.,channel.z) * smoothstep(3.,19.,site.y);
          diffuseColor.rgb = mix(soil,diffuseColor.rgb,cliff);
          diffuseColor.rgb = mix(diffuseColor.rgb * (.5 + .92*broad.r + .4*grain.g), gravel, stoneBank);
          vec2 current = vec2(channel.x + 1.7*broad.r, p.y - time * 2.3);
          vec3 eddy = texture2D(weather, current * vec2(.115,.034) + .045 * broad.rg).rgb;
          float crest = texture2D(weather, (current + eddy.rr * .45) * vec2(.08,.29) + vec2(0.,time*.23)).r;
          float grazing = pow(1. - abs(normalize(cameraPosition - site).y), 3.);
          vec3 pool = mix(vec3(.075,.41,.312), vec3(.008,.132,.151), smoothstep(1.,7.,bank + 3.*broad.r));
          vec3 skyLight = mix(vec3(.05,.14,.14), vec3(.46,.73,.86),smoothstep(.24,.66,crest+.32*eddy.r));
          pool = mix(pool * (.52 + .85 * eddy.r + .23 * grain.g), skyLight, grazing * (.21 + .7*crest));
          float foam = smoothstep(.94,1.22,eddy.r*.6 + crest + .3*(1. - smoothstep(.2,2.5,bank)));
          diffuseColor.rgb = mix(diffuseColor.rgb, pool + vec3(.72,.86,.93) * foam, riverMask);
          totalEmissiveRadiance += riverMask * (.13 * pool + vec3(.38) * smoothstep(.73,.87,crest));
        #elif defined(SAND)
          float beds = sin(.86 * site.y + 5. * broad.r + .016 * p.x);
          diffuseColor.rgb *= mix(vec3(1.), vec3(.78,.53,.38) + .09*beds, smoothstep(1.,23.,site.y));
          float ripplePhase = p.y * 14. + 8. * grain.r + 14. * broad.r;
          float resolved = 1. - smoothstep(1., 3.14, fwidth(ripplePhase));
          detail += .06 * sin(ripplePhase) * resolved * (1.-smoothstep(5.,35.,length(vViewPosition)));
        #endif
        #ifdef HARBOR
          vec2 joint = abs(fract(p / 5. + .5) - .5);
          // Filter the 3 cm joints over the ground footprint of a pixel.
          vec2 pixel = max(fwidth(p) / 5., vec2(.0001));
          vec2 seam = clamp(.5 + (.003 - joint) / pixel, 0., 1.);
          seam = min(seam, .006 / pixel);
          detail *= 1. - .39 * max(seam.x, seam.y);
          float coast = p.y - shoreline(p.x);
          if (coast > 0.) {
            vec2 waves = p * vec2(.009,.076) + .45 * broad.rg + .16 * sin(.025*p.yx);
            float ripple = texture2D(weather, waves + time * .018).r + texture2D(weather, waves * 2.37 - time * .014).r;
            ripple += .34 * (grain.g - .5);
            ripple = mix(ripple, .88 + .18*broad.r, smoothstep(65., 395., length(vViewPosition)));
            float glint = pow(max(0., 1. - abs(normalize(vViewPosition).y)), 3.);
            diffuseColor.rgb = mix(vec3(.012,.119,.155), vec3(.09,.235,.34), glint) * (.25 + .78 * ripple);
            detail = 1. + 2.5 * smoothstep(1.38,1.6,ripple) + 1.4 * (1. - smoothstep(0.,3.,coast));
          }
        #endif
        diffuseColor.rgb *= detail;
        // The pad and its ring are paint on the terrain. Integrate both edges
        // over a pixel so the narrow stripe also survives oblique FPV views.
        float radius = length(p - padCenter);
        float footprint = clamp(fwidth(radius), .0001, 1.5);
        vec3 disks = clamp(.5 + (vec3(1.5, 1.05, .9) - radius) / footprint, 0., 1.);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.019, .036, .058), disks.x);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1., .61, .004), disks.y - disks.z);
        #ifdef NIGHT
          totalEmissiveRadiance = mix(totalEmissiveRadiance, diffuseColor.rgb * .9, disks.x);
        #endif
      `,
      ).replace(
        '#include <fog_fragment>',
        /* glsl */ `
        vec3 look = site - cameraPosition;
        float range = length(look);
        float fade = max(smoothstep(1250.,2100.,range),smoothstep(1600.,2150.,length(site.xz)));
        float mist = .77 * (1.-exp(-max(0.,range-90.) * .00125));
        gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(haze,1.)).rgb, mist);
        if (fade > 0.) gl_FragColor.rgb = mix(gl_FragColor.rgb,linearToOutputTexel(vec4(planet(normalize(look)),1.)).rgb,fade);
      `,
      );
  };
  const mesh = new THREE.Mesh(terrain.geometry, ground);
  mesh.receiveShadow = true;
  mesh.renderOrder = 10;
  root.add(mesh);
  return (altitude: number, seconds: number) => {
    uniforms.height.value = Math.max(0, altitude);
    uniforms.dip.value = horizonDip(altitude);
    uniforms.time.value = seconds;
  };
}
