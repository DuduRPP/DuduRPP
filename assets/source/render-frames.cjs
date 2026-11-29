const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const morphPoses = require('./morph-poses.cjs');

function decodePng(file, width, height) {
  const decoded = spawnSync('ffmpeg', [
    '-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1',
  ], { maxBuffer: 10 * 1024 * 1024 });
  if (decoded.error || decoded.status !== 0 || decoded.stdout.length !== width * height * 4) {
    throw new Error('Could not decode ' + file + '\n' + (decoded.error || decoded.stderr));
  }
  return { width, height, rgba: decoded.stdout };
}

function visibleBounds(image) {
  let left = image.width, top = image.height, right = -1, bottom = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.rgba[(y * image.width + x) * 4 + 3] < 128) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left) throw new Error('The scene sprite is empty.');
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

function findPane(image) {
  const { width, height, rgba } = image;
  const pane = new Uint8Array(width * height);
  const queue = new Int32Array(pane.length);
  const seed = Math.floor(height / 2) * width + Math.floor(width / 2);
  let head = 0, tail = 0;
  function add(pixel) {
    if (pane[pixel] || rgba[pixel * 4 + 3] >= 160) return;
    pane[pixel] = 1;
    queue[tail++] = pixel;
  }
  add(seed);
  while (head < tail) {
    const pixel = queue[head++];
    const x = pixel % width;
    if (x === 0 || x === width - 1 || pixel < width || pixel >= width * (height - 1)) {
      throw new Error('The frame opening runs to the exterior.');
    }
    add(pixel - 1);
    add(pixel + 1);
    add(pixel - width);
    add(pixel + width);
  }
  if (tail < 100000) throw new Error('The frame opening is not transparent.');
  return pane;
}

function sample(image, x, y, out, offset) {
  const left = Math.floor(x), top = Math.floor(y);
  if (left < 0 || top < 0 || left >= image.width - 1 || top >= image.height - 1) {
    out.fill(0, offset, offset + 4);
    return;
  }
  const across = x - left, down = y - top;
  const first = (top * image.width + left) * 4;
  const nextRow = first + image.width * 4;
  const source = image.rgba;
  const firstWeight = (1 - across) * (1 - down) * source[first + 3];
  const rightWeight = across * (1 - down) * source[first + 7];
  const downWeight = (1 - across) * down * source[nextRow + 3];
  const crossWeight = across * down * source[nextRow + 7];
  const opacity = firstWeight + rightWeight + downWeight + crossWeight;
  if (opacity < 1) {
    out.fill(0, offset, offset + 4);
    return;
  }
  out[offset + 3] = Math.round(opacity);
  for (let channel = 0; channel < 3; channel++) {
    out[offset + channel] = Math.round((
      source[first + channel] * firstWeight + source[first + 4 + channel] * rightWeight +
      source[nextRow + channel] * downWeight + source[nextRow + 4 + channel] * crossWeight
    ) / opacity);
  }
}

function overlay(foreground, background, offset) {
  const frontAlpha = foreground[offset + 3] / 255;
  const remaining = background[offset + 3] * (1 - frontAlpha) / 255;
  if (!frontAlpha) return;
  const alpha = frontAlpha + remaining;
  for (let channel = 0; channel < 3; channel++) {
    const i = offset + channel;
    background[i] = Math.round((foreground[i] * frontAlpha + background[i] * remaining) / alpha);
  }
  background[offset + 3] = Math.round(alpha * 255);
}

const clamp = value => Math.max(0, Math.min(1, value));
const ease = (start, end, value) => {
  const fraction = clamp((value - start) / (end - start));
  return fraction * fraction * (3 - 2 * fraction);
};
const mix = (start, end, amount) => start + (end - start) * amount;
const color = hex => [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
const mixColor = (start, end, amount) => start.map((channel, index) => mix(channel, end[index], amount));
const circle = (u, v, x, y, radius) => 1 - ease(radius - 0.003, radius + 0.003, Math.hypot(u - x, (v - y) * 1.19));

const paletteStops = [
  [0.00, '9BBBD7', 'E2ECE3', '8AA2BD', '90A990'],
  [0.18, 'A9BBD8', 'FBE1B9', '949CB9', '9DAD91'],
  [0.29, 'AF97BE', 'F3B298', 'A391B2', 'AF96A3'],
  [0.43, '55567E', 'A781A7', '787394', '6B6388'],
  [0.60, '343653', '6B618D', '585877', '555473'],
  [0.75, '6B6E9B', 'D5A4B7', '8984A7', '8580A1'],
  [0.89, 'A1B4D0', 'F7CDB4', '929FBA', '8EA092'],
  [1.00, '9BBBD7', 'E2ECE3', '8AA2BD', '90A990'],
].map(([phase, ...entries]) => [phase, entries.map(color)]);
const sunColor = color('FFE0A0');
const eveningSun = color('FFAA88');
const moonColor = color('FCE8BF');
const cloudColor = color('FFF3EC');
const starColor = color('F5E7D6');
const stars = [[.48, .26, .020], [.57, .43, .015], [.72, .18, .018], [.80, .43, .012], [.39, .40, .011]];

// Window-relative silhouettes from the distant summit to the ridge beneath the torii.
const fujiRidge = [
  [.00, .824], [.22, .774], [.34, .728], [.43, .667], [.51, .594], [.57, .536],
  [.611, .505], [.642, .490], [.700, .490], [.733, .504], [.79, .544],
  [.85, .598], [.92, .655], [1.05, .729],
];
const snowLine = [
  [.44, .598], [.515, .608], [.562, .617], [.585, .591], [.626, .615], [.660, .579],
  [.698, .614], [.731, .589], [.767, .614], [.797, .600], [.865, .617],
];
const westHills = [
  [.00, .841], [.20, .758], [.30, .745], [.36, .718], [.41, .722], [.47, .747],
  [.53, .774], [.62, .776], [.68, .798], [.78, .838], [.90, .860], [1.04, .874],
];
const eastHills = [
  [.00, .980], [.25, .933], [.42, .887], [.55, .855], [.65, .823], [.733, .785],
  [.779, .773], [.824, .773], [.866, .784], [.934, .819], [1.04, .844],
];
const branches = [
  [1.03, .273, .872, .248, .017], [.872, .248, .754, .199, .012],
  [.754, .199, .645, .149, .007], [.754, .199, .777, .133, .006],
  [.870, .247, .903, .189, .007], [.872, .248, .848, .294, .009],
  [.848, .294, .783, .330, .006], [.895, .251, .931, .287, .007],
];
const blossoms = [
  [.645, .146, .042, .18], [.698, .175, .045, -.28], [.750, .202, .054, .37],
  [.777, .134, .040, .14], [.814, .226, .047, .05], [.886, .190, .047, -.32],
  [.924, .266, .052, .39], [.853, .292, .052, .19], [.778, .331, .044, -.25],
].map(([x, y, radius, angle], index) => ({
  x, y, radius, pink: index % 3 !== 2,
  petals: Array.from({ length: 5 }, (_, petal) => {
    const direction = angle + petal * 2 * Math.PI / 5;
    return [Math.cos(direction), Math.sin(direction)];
  }),
}));
const petalPaths = [
  { x: .735, y: .237, drift: -.205, fall: .526, sway: .034, size: .022, offset: .06, cycles: 3 },
  { x: .851, y: .302, drift: -.125, fall: .431, sway: .052, size: .019, offset: .46, cycles: 3 },
  { x: .912, y: .294, drift: -.160, fall: .493, sway: .032, size: .020, offset: .71, cycles: 2 },
  { x: .789, y: .365, drift: -.230, fall: .446, sway: .038, size: .017, offset: .24, cycles: 2 },
];
const mountainShade = color('555D7A');
const snowDay = color('F3F2ED');
const snowDusk = color('F8E0D8');
const snowNight = color('C0BEDC');
const snowShadow = color('8988AC');
const blossomLighting = [
  ['7B5060', '736081'], // bark
  ['FFE3E4', 'EDC9E1'], // light petals
  ['F6A1B9', 'CD8EBF'], // pink petals
  ['C16B90', 'A26494'], // flower centers
  ['FFF2CF', 'F9D9E9'], // pollen
].map(pair => pair.map(color));
const gateLighting = [
  ['CF584B', 'AD6170'],
  ['923D43', '784253'],
].map(pair => pair.map(color));

function profileHeight(points, x) {
  const next = points.findIndex(([u]) => u >= x);
  if (next < 0) return points.at(-1)[1];
  if (next === 0) return points[0][1];
  const [left, low] = points[next - 1];
  const [right, high] = points[next];
  return mix(low, high, (x - left) / (right - left));
}

function gateAt(u, v) {
  const x = u - .804;
  if (Math.abs(x) > .077 || v < .638 || v > .802) return [0, 0];
  const roofline = .655 - .012 * (x / .076) ** 2;
  const roofMask = 1 - ease(.072, .077, Math.abs(x));
  const beam = roofMask * (1 - ease(.004, .009, Math.abs(v - roofline)));
  const roofShade = roofMask * (1 - ease(.002, .005, Math.abs(v - roofline + .006)));
  const opening = Math.min(
    strokeDistance(x, v, -.040, .666, -.046, .796, .0085),
    strokeDistance(x, v, .040, .666, .046, .796, .0085),
    strokeDistance(x, v, -.062, .693, .062, .693, .0060),
  );
  return [Math.max(beam, 1 - ease(-.002, .002, opening)), roofShade];
}

function blossomCoverage(dx, dy, petals) {
  let bloom = 0;
  for (const [cos, sin] of petals) {
    const along = dx * cos + dy * sin;
    const across = dx * sin - dy * cos;
    const edge = Math.hypot((along - .48) / .57, across / .38);
    const cleft = ease(.88, 1.05, along) * (1 - ease(.02, .10, Math.abs(across)));
    bloom = Math.max(bloom, (1 - ease(.94, 1.045, edge)) * (1 - cleft));
  }
  return bloom;
}

function landscapeAt(u, v) {
  const ridge = profileHeight(fujiRidge, u);
  const snow = profileHeight(snowLine, u);
  const west = profileHeight(westHills, u);
  const east = profileHeight(eastHills, u);
  const [gate, gateRoof] = gateAt(u, v);
  const terrain = {
    mountain: ease(ridge - .004, ridge + .004, v),
    snow: 1 - ease(snow - .003, snow + .003, v),
    shade: ease(.670, .736, u - (v - .49) * .22),
    westHill: ease(west - .004, west + .004, v),
    eastHill: ease(east - .004, east + .004, v),
    gate, gateRoof,
    branch: 0, lightPetals: 0, pinkPetals: 0, flowerCenters: 0, pollen: 0,
  };
  if (u < .59 || v < .095 || v > .38) return terrain;

  for (const segment of branches) {
    const distance = strokeDistance(u, v, ...segment);
    terrain.branch = Math.max(terrain.branch, 1 - ease(-.003, .002, distance));
  }
  for (const { x, y, radius, pink, petals } of blossoms) {
    const dx = (u - x) / radius;
    const dy = (v - y) * 1.19 / radius;
    const distance = Math.hypot(dx, dy);
    if (distance >= 1.1) continue;
    const petal = blossomCoverage(dx, dy, petals);
    const tint = pink ? 'pinkPetals' : 'lightPetals';
    terrain[tint] = Math.max(terrain[tint], petal);
    terrain.flowerCenters = Math.max(terrain.flowerCenters, 1 - ease(.17, .32, distance));
    terrain.pollen = Math.max(terrain.pollen, 1 - ease(.047, .12, Math.hypot(dx + .05, dy + .06)));
  }
  return terrain;
}

function petalsAt(fraction) {
  return petalPaths.map(track => {
    const progress = (fraction * track.cycles + track.offset) % 1;
    const turn = (1.7 * progress + track.offset) * 2 * Math.PI;
    const angle = -.45 + Math.sin(turn) * .96;
    return {
      x: track.x + track.drift * progress + track.sway * Math.sin(progress * 3 * Math.PI) * Math.sin(progress * Math.PI),
      y: track.y + track.fall * progress * (.79 + .21 * progress),
      size: track.size,
      width: .36 + .36 * Math.abs(Math.cos(turn)),
      cos: Math.cos(angle), sin: Math.sin(angle),
      opacity: ease(.045, .15, progress) * (1 - ease(.80, .98, progress)),
    };
  });
}

function timeOfDay(fraction) {
  const high = paletteStops.findIndex(([phase]) => phase > fraction);
  const [from, a] = paletteStops[high - 1];
  const [to, b] = paletteStops[high];
  const colors = a.map((value, i) => mixColor(value, b[i], ease(from, to, fraction)));
  const day = ((fraction + 0.14) % 1) / 0.49;
  const night = (fraction - 0.31) / 0.51;
  const dusk = ease(.11, .28, fraction) * (1 - ease(.31, .49, fraction));
  const starlight = ease(0.36, 0.52, fraction) * (1 - ease(0.64, 0.83, fraction));
  const snow = mixColor(mixColor(snowDay, snowDusk, dusk), snowNight, starlight);
  return {
    colors,
    mountains: [colors[2], mixColor(colors[2], mountainShade, .30 + .12 * starlight)],
    foothills: [mixColor(colors[2], colors[3], .65), colors[3]],
    snow: [snow, mixColor(snow, snowShadow, .24 + .10 * starlight)],
    blossoms: blossomLighting.map(([day, night]) => mixColor(day, night, starlight)),
    gate: gateLighting.map(([day, night]) => mixColor(day, night, starlight)),
    petals: petalsAt(fraction),
    sun: {
      x: 0.33 + 0.48 * day,
      y: 0.77 - 0.52 * Math.sin(Math.PI * day),
      strength: ease(0, 0.16, day) * (1 - ease(0.84, 1, day)),
      color: mixColor(sunColor, eveningSun, ease(0.59, 0.98, day)),
    },
    moon: {
      x: 0.45 + 0.37 * night,
      y: 0.78 - 0.53 * Math.sin(Math.PI * night),
      strength: ease(0, 0.18, night) * (1 - ease(0.82, 1, night)),
    },
    stars: starlight,
    cloudShift: Math.sin(fraction * Math.PI * 2) * 0.078,
  };
}

function cloudCoverage(u, v, x, y, size) {
  return Math.max(
    circle(u, v, x - 0.067 * size, y, 0.050 * size),
    circle(u, v, x - 0.010 * size, y - 0.022 * size, 0.072 * size),
    circle(u, v, x + 0.055 * size, y, 0.049 * size),
  );
}

function paintSky(frame, index, u, v, terrain, time) {
  const [top, bottom] = time.colors;
  const { sun, moon } = time;
  let pixel = mixColor(top, bottom, ease(0.04, 0.83, v));
  for (const [x, y, r] of stars) {
    const dx = Math.abs(u - x), dy = Math.abs(v - y) * 1.19;
    const cross = 1 - ease(r * 0.80, r, Math.min(dx * 3.1 + dy, dy * 3.1 + dx));
    if (cross > 0) pixel = mixColor(pixel, starColor, time.stars * cross);
  }
  if (sun.strength > 0) pixel = mixColor(pixel, sun.color, sun.strength * circle(u, v, sun.x, sun.y, 0.079));
  if (moon.strength > 0) {
    const crescent = circle(u, v, moon.x, moon.y, 0.092) *
      (1 - circle(u, v, moon.x + 0.043, moon.y - 0.035, 0.080));
    pixel = mixColor(pixel, moonColor, crescent * moon.strength);
  }
  const cloud = Math.max(
    cloudCoverage(u, v, 0.55 + time.cloudShift, 0.52, 0.92),
    cloudCoverage(u, v, 0.82 + time.cloudShift * 0.52, 0.61, 0.59) * 0.80,
  );
  if (cloud > 0) pixel = mixColor(pixel, cloudColor, cloud * mix(0.60, 0.20, time.stars));
  if (terrain.mountain > 0) {
    const rock = mixColor(...time.mountains, terrain.shade);
    const snow = mixColor(...time.snow, terrain.shade);
    pixel = mixColor(pixel, mixColor(rock, snow, terrain.snow), terrain.mountain);
  }
  if (terrain.westHill > 0) pixel = mixColor(pixel, time.foothills[0], terrain.westHill);
  if (terrain.gate > 0) pixel = mixColor(pixel, time.gate[0], terrain.gate);
  if (terrain.gateRoof > 0) pixel = mixColor(pixel, time.gate[1], terrain.gateRoof);
  if (terrain.eastHill > 0) pixel = mixColor(pixel, time.foothills[1], terrain.eastHill);

  const [bark, light, pink, centers, pollen] = time.blossoms;
  if (terrain.branch > 0) pixel = mixColor(pixel, bark, terrain.branch);
  if (terrain.lightPetals > 0) pixel = mixColor(pixel, light, terrain.lightPetals);
  if (terrain.pinkPetals > 0) pixel = mixColor(pixel, pink, terrain.pinkPetals);
  if (terrain.flowerCenters > 0) pixel = mixColor(pixel, centers, terrain.flowerCenters);
  if (terrain.pollen > 0) pixel = mixColor(pixel, pollen, terrain.pollen);
  for (const petal of time.petals) {
    const dx = (u - petal.x) / petal.size;
    const dy = (v - petal.y) * 1.19 / petal.size;
    if (Math.abs(dx) > 1.12 || Math.abs(dy) > 1.12) continue;
    const along = dx * petal.cos + dy * petal.sin;
    const across = dx * petal.sin - dy * petal.cos;
    const taper = 1 - .21 * along;
    const edge = Math.hypot(along, across / (petal.width * taper));
    const coverage = (1 - ease(.82, 1.08, edge)) * petal.opacity;
    if (coverage > 0) pixel = mixColor(pixel, mixColor(pink, light, .48 + .25 * along), coverage);
  }
  for (let channel = 0; channel < 3; channel++) frame[index + channel] = Math.round(pixel[channel]);
  frame[index + 3] = 255;
}

function fingerField(x, y, center, span, top, bottom) {
  const side = 1 - ease(span * .29, span, Math.abs(x - center));
  return side * ease(top, top + 15, y) * (1 - ease(bottom - 16, bottom, y));
}

const beats = [
  { until: 4.04, pose: 'typing', blend: 0.135 },
  { until: 4.28, pose: 'facepalmAnticipation', blend: 0.105 },
  { until: 4.52, pose: 'facepalmReach', blend: 0.120 },
  { until: 5.80, pose: 'facepalm', blend: 0.125 },
  { until: 6.05, pose: 'facepalmReach', reverse: true, blend: 0.105 },
  { until: 6.29, pose: 'facepalmAnticipation', reverse: true, blend: 0.125 },
  { until: 8.08, pose: 'typing', blend: 0.17 },
  { until: 8.47, pose: 'headphoneGrab', blend: 0.15 },
  { until: 8.77, pose: 'headphonesRaising', blend: 0.145 },
  { until: 9.12, pose: 'headphoneLift', blend: 0.16 },
  { until: 9.44, pose: 'headphonesRelease', blend: 0.145 },
  { until: 13.22, pose: 'headphoneDance', blend: 0.16 },
  { until: 13.53, pose: 'headphonesRelease', reverse: true, blend: 0.145 },
  { until: 13.88, pose: 'headphoneLift', reverse: true, blend: 0.155 },
  { until: 14.20, pose: 'headphonesRaising', reverse: true, blend: 0.15 },
  { until: 14.56, pose: 'headphoneGrab', reverse: true, blend: 0.17 },
  { until: Infinity, pose: 'typing', blend: 0 },
];

function stageMotion(seconds, index) {
  const beat = beats[index];
  const startsAt = beats[index - 1]?.until ?? 0;
  const elapsed = Math.max(0, Math.min(seconds - startsAt, beat.until - startsAt));
  const remaining = beat.until - startsAt - elapsed;
  const progress = elapsed / (elapsed + remaining);
  const gesture = ease(0, 1, beat.reverse ? 1 - progress : progress);

  switch (beat.pose) {
    case 'facepalmAnticipation':
      return { pose: beat.pose, x: mix(-17, -16, gesture), y: mix(-6, -3, gesture), tilt: 0 };
    case 'facepalmReach':
      return { pose: beat.pose, x: mix(-18, -2, gesture), y: mix(-3, 4, gesture), tilt: 0.014 * gesture };
    case 'facepalm': {
      const slump = ease(0, 0.36, elapsed) * ease(0, 0.26, remaining);
      return { pose: beat.pose, x: slump * 2, y: slump * 9, tilt: slump * 0.034 };
    }
    case 'headphoneGrab':
      return { pose: beat.pose, x: 0, y: mix(6, -2, gesture), tilt: 0 };
    case 'headphonesRaising':
      return { pose: beat.pose, x: 0, y: mix(9, 2, gesture), tilt: 0 };
    case 'headphoneLift':
      return { pose: beat.pose, x: 0, y: mix(2, -3, gesture), tilt: 0.013 * gesture };
    case 'headphonesRelease':
      return { pose: beat.pose, x: 0, y: mix(-3, 0, gesture), tilt: 0.012 };
    case 'headphoneDance': {
      const sway = Math.sin(elapsed * Math.PI * 2 * 1.02);
      const bounce = (1 - Math.cos(elapsed * Math.PI * 2 * 2.04)) / 2;
      const strength = ease(0, 0.24, elapsed) * ease(0, 0.30, remaining);
      return {
        pose: beat.pose,
        x: 7 * sway * strength,
        y: -9 * bounce * strength,
        tilt: 0.062 * sway * strength,
        fistLift: 6 * bounce * strength,
        music: { elapsed, remaining },
      };
    }
    default:
      return { pose: 'typing', tapping: ease(0, 0.25, elapsed + (index === 0 ? 0.25 : 0)) * ease(0, 0.25, remaining) };
  }
}

function actingAt(seconds) {
  const active = beats.findIndex(beat => seconds < beat.until);
  const cut = beats.findIndex(beat => Math.abs(seconds - beat.until) < beat.blend);
  if (cut < 0) return { before: stageMotion(seconds, active) };

  const { until, blend } = beats[cut];
  return {
    before: stageMotion(seconds, cut),
    after: stageMotion(seconds, cut + 1),
    amount: ease(until - blend, until + blend, seconds),
  };
}

function laptopLeftEdge(y) {
  if (y <= 359) return 422 - Math.max(0, y - 351) * 0.55;
  if (y <= 373) return 417.6 - (y - 359) * 0.78;
  return 406.68 - (y - 373) * 0.285;
}

function fixedForeground(x, y, overlap = 0) {
  return y >= 527 + overlap ||
    (y >= 520 + overlap && x >= 257 + overlap) ||
    (y >= 349 + overlap && x >= laptopLeftEdge(y) + overlap);
}

function deskSamplePoint(x, y) {
  const stretch = ease(527, 531, y);
  if (x < 99) x = mix(x, 99 + (x - 99) * .59, stretch);
  if (x > 568) x = mix(x, 568 + (x - 568) * .49, stretch);
  if (y > 542) y = 542 + (y - 542) * .73;
  return [x, y];
}

function propsClearance(x, y) {
  const edge = laptopLeftEdge(y);
  const lid = 1 - ease(339, 349, y) * ease(edge - 18, edge, x);
  return lid * (1 - ease(507, 521, y));
}

function bodyMotionWeight(x, y) {
  const lap = 1 - ease(398, 521, y);
  const clearOfChair = 1 - ease(352, 405, y) * (1 - ease(104, 159, x));
  return lap * propsClearance(x, y) * clearOfChair;
}

function fistWeight(x, y) {
  return 1 - ease(16, 53, Math.hypot(x - 185, y - 397));
}

function movePoint([x, y], action) {
  if (action.pose === 'typing') return [x, y];
  const weight = bodyMotionWeight(x, y);
  const dx = action.x - action.tilt * (y - 422);
  const dy = action.y + action.tilt * (x - 248) - fistWeight(x, y) * (action.fistLift ?? 0);
  return [x + dx * weight, y + dy * weight];
}

function separateForeground(poses) {
  const reference = poses.headphoneGrab;
  const plate = { ...reference, rgba: Buffer.from(reference.rgba) };
  const actors = Object.values(poses);

  // Keep a narrow overlap under the rigid plate where the sleeve meets the lid.
  for (let y = 349; y < reference.height; y++) {
    for (let x = 0; x < reference.width; x++) {
      if (!fixedForeground(x, y, 3)) continue;
      const offset = (y * reference.width + x) * 4;
      for (const actor of actors) actor.rgba.fill(0, offset, offset + 4);
    }
  }
  return plate;
}

const noteTracks = [
  { start: 0.04, x: 468.5, y: 323.75, drift: 31.25, rise: 72.5, size: 1.30, tilt: -0.17, fill: color('E8C5FC') },
  { start: 0.51, x: 522.25, y: 288.75, drift: 21.25, rise: 65, size: 1.05, tilt: 0.21, fill: color('FFE2B5') },
];
const noteOutline = color('645275');

function strokeDistance(x, y, x0, y0, x1, y1, radius) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const position = clamp(((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy));
  return Math.hypot(x - x0 - position * dx, y - y0 - position * dy) - radius;
}

function noteDistance(x, y) {
  const head = (Math.hypot((x + 3) / 5.6, (y - 5.9) / 4.1) - 1) * 4.1;
  const stem = strokeDistance(x, y, 1.4, 5.5, 1.4, -12.6, 1.75);
  const flag = Math.min(
    strokeDistance(x, y, 1.4, -12.6, 7.1, -10.0, 1.65),
    strokeDistance(x, y, 7.1, -10.0, 9.6, -5.8, 1.65),
    strokeDistance(x, y, 9.6, -5.8, 8.4, -3.5, 1.45),
  );
  return Math.min(head, stem, flag);
}

function paintMusic(frame, camera, { elapsed, remaining }) {
  const { width, height, sourceScale } = camera;
  for (const track of noteTracks) {
    const age = elapsed - track.start;
    if (age < 0) continue;
    const rise = (age % 1.42) / 1.42;
    const opacity = ease(0, 0.12, rise) * (1 - ease(0.68, 1, rise)) * ease(0, 0.24, remaining);
    const [cx, cy] = camera.toFrame([
      track.x + track.drift * rise,
      track.y - track.rise * rise + 2.5 * Math.sin(rise * Math.PI * 2),
    ]);
    const size = track.size / sourceScale;
    const cos = Math.cos(track.tilt);
    const sin = Math.sin(track.tilt);
    const radius = Math.ceil(17 * size);
    for (let y = Math.max(0, Math.floor(cy) - radius); y < Math.min(height, Math.ceil(cy) + radius); y++) {
      for (let x = Math.max(0, Math.floor(cx) - radius); x < Math.min(width, Math.ceil(cx) + radius); x++) {
        const dx = (x - cx) / size;
        const dy = (y - cy) / size;
        const distance = noteDistance(dx * cos + dy * sin, dy * cos - dx * sin);
        const coverage = opacity * (1 - ease(1.15, 2.25, distance));
        if (coverage <= 0) continue;
        const tint = 1 - ease(-0.45, 0.65, distance);
        const offset = (y * width + x) * 4;
        const behind = frame[offset + 3] / 255 * (1 - coverage);
        const alpha = coverage + behind;
        for (let channel = 0; channel < 3; channel++) {
          const ink = mix(noteOutline[channel], track.fill[channel], tint);
          frame[offset + channel] = Math.round((frame[offset + channel] * behind + ink * coverage) / alpha);
        }
        frame[offset + 3] = Math.round(alpha * 255);
      }
    }
  }
}

function renderFrames({ posePaths, windowPath, canPath }, outputPath, { width, height, frameCount, framesPerSecond }) {
  const poses = Object.fromEntries(Object.entries(posePaths).map(([name, file]) => [name, decodePng(file, 640, 640)]));
  const foreground = separateForeground(poses);
  const windowImage = decodePng(windowPath, 1254, 1254);
  const bounds = visibleBounds(windowImage);
  const pane = findPane(windowImage);
  const can = decodePng(canPath, 384, 384);
  const canBounds = visibleBounds(can);
  const canHeight = 96;
  const canWidth = canBounds.width / canBounds.height * canHeight;
  const canCenter = 53;
  const canFoot = 542;
  const canLeft = canCenter - canWidth / 2;
  const canTop = canFoot - canHeight;
  const contactShadow = color('6F6D50');
  const poseImages = Object.fromEntries(Object.keys(poses).map(name => [name, Buffer.alloc(width * height * 4)]));
  const trim = Buffer.alloc(width * height * 4);
  const windowPixels = [];
  const fingerPixels = [];
  const bodyPixels = [];
  const poseEntries = Object.entries(poses);
  const sourceScale = 520 / height;
  const cameraTop = 60;
  const fixedLayer = Buffer.alloc(width * height * 4);
  const canLayer = Buffer.alloc(width * height * 4);
  const fixedPixels = [];
  const motionWeights = new Float32Array(width * height);
  const camera = {
    width, height, sourceScale, motionWeights,
    toFrame: ([x, y]) => [x / sourceScale - 0.5, (y - cameraTop) / sourceScale - 0.5],
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const sourceX = (x + 0.5) * sourceScale;
      const sourceY = cameraTop + (y + 0.5) * sourceScale;
      for (const [name, pose] of poseEntries) sample(pose, sourceX, sourceY, poseImages[name], index);
      if (fixedForeground(sourceX, sourceY)) {
        const [deskX, deskY] = deskSamplePoint(sourceX, sourceY);
        sample(foreground, deskX, deskY, fixedLayer, index);
        // The rendered interiors of the prop artwork are nearly opaque.
        if (fixedLayer[index + 3] >= 248) fixedLayer[index + 3] = 255;
        const distance = Math.hypot((sourceX - canCenter) / 35, (sourceY - canFoot) / 4.5);
        const shade = .24 * (1 - ease(.55, 1, distance));
        for (let channel = 0; channel < 3; channel++) {
          fixedLayer[index + channel] = Math.round(mix(fixedLayer[index + channel], contactShadow[channel], shade));
        }
      }

      const canU = (sourceX - canLeft) / canWidth;
      const canV = (sourceY - canTop) / canHeight;
      if (canU > -.03 && canU < 1.03 && canV > -.03 && canV < 1.03) {
        sample(can, canBounds.x + canU * canBounds.width, canBounds.y + canV * canBounds.height, canLayer, index);
        if (canLayer[index + 3] >= 248) canLayer[index + 3] = 255;
        overlay(canLayer, fixedLayer, index);
      }
      if (fixedLayer[index + 3]) fixedPixels.push(index);
      motionWeights[index / 4] = propsClearance(sourceX, sourceY);

      const u = (sourceX - 344) / 257;
      const v = (sourceY - 86) / 306;
      if (u > -0.02 && u < 1.02 && v > -0.02 && v < 1.02) {
        const windowX = bounds.x + u * bounds.width;
        const windowY = bounds.y + v * bounds.height;
        sample(windowImage, windowX, windowY, trim, index);
        const p = Math.round(windowY) * windowImage.width + Math.round(windowX);
        const grow = 5;
        const glass = Boolean(pane[p] || pane[p - grow] || pane[p + grow] ||
          pane[p - grow * windowImage.width] || pane[p + grow * windowImage.width]);
        if (glass || trim[index + 3] > 0) windowPixels.push({ index, u, v, terrain: glass ? landscapeAt(u, v) : null });
      }

      const near = fingerField(sourceX, sourceY, 314, 37, 470, 523);
      const far = fingerField(sourceX, sourceY, 364, 20, 463, 522);
      if (near > 0 || far > 0) fingerPixels.push({ index, x: sourceX, y: sourceY, near, far });

      const weight = bodyMotionWeight(sourceX, sourceY);
      if (weight > 0) {
        const fist = fistWeight(sourceX, sourceY);
        bodyPixels.push({ index, x: sourceX, y: sourceY, weight, fist });
      }
    }
  }

  const taps = Math.round(frameCount / framesPerSecond * 1.875);
  function renderCharacter(action, phase) {
    const sprite = poses[action.pose];
    const basePose = poseImages[action.pose];
    const character = Buffer.from(basePose);
    if (action.pose === 'typing') {
      const handPulse = offset => Math.pow((1 - Math.cos(2 * Math.PI * (taps * phase + offset))) / 2, 1.42);
      const nearLift = handPulse(0) * (8.5 + 2.4 * Math.sin(phase * Math.PI * 16)) * action.tapping;
      const farLift = handPulse(0.48) * (7.2 + 1.8 * Math.sin(phase * Math.PI * 14 + 0.7)) * action.tapping;
      for (const { index, x, y, near, far } of fingerPixels) {
        const rise = near * nearLift + far * farLift;
        sample(sprite, x - near * nearLift * 0.13 + far * farLift * 0.10, y + rise, character, index);
        if ((character[index + 3] >= 120) !== (basePose[index + 3] >= 120)) {
          basePose.copy(character, index, index, index + 4);
        }
      }
    } else {
      for (const { index, x, y, weight, fist } of bodyPixels) {
        const dx = action.x - action.tilt * (y - 422);
        const dy = action.y + action.tilt * (x - 248) - fist * (action.fistLift ?? 0);
        sample(sprite, x - dx * weight, y - dy * weight, character, index);
      }
    }
    return character;
  }

  const file = fs.openSync(outputPath, 'wx');
  try {
    for (let frameNumber = 0; frameNumber < frameCount; frameNumber++) {
      const phase = frameNumber / frameCount;
      const time = timeOfDay(phase);
      const { before, after, amount } = actingAt(frameNumber / framesPerSecond);
      const active = after && amount >= 0.5 ? after : before;
      const cel = renderCharacter(active, phase);
      const character = after ? morphPoses(cel, before, after, amount, camera, movePoint, sample) : cel;

      const frame = Buffer.from(character);
      for (const { index, u, v, terrain } of windowPixels) {
        if (character[index + 3] === 255) continue;
        if (terrain) paintSky(frame, index, u, v, terrain, time);
        else frame.fill(0, index, index + 4);
        overlay(trim, frame, index);
        overlay(character, frame, index);
      }
      const music = before.music ?? after?.music;
      if (music) paintMusic(frame, camera, music);
      for (const offset of fixedPixels) overlay(fixedLayer, frame, offset);
      fs.writeSync(file, frame);
    }
  } finally {
    fs.closeSync(file);
  }
}

module.exports = renderFrames;
