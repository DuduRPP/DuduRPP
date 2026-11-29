// Source-space pins follow the same features in every 640 × 640 drawing.
// Rows track the hair, face, shoulder and sleeves, then palms and earcups.
const landmarks = {
  typing: [
    [256, 76], [76, 222], [405, 217], [261, 183],
    [158, 311], [253, 284], [327, 281], [292, 335], [289, 369],
    [149, 370], [124, 486], [288, 493], [360, 493], [232, 414], [314, 405], [270, 445],
  ],
  facepalmAnticipation: [
    [239, 74], [96, 224], [429, 224], [292, 197],
    [182, 314], [262, 297], [336, 299], [303, 345], [296, 372],
    [148, 369], [124, 486], [288, 493], [363, 401], [234, 415], [315, 405], [270, 446],
  ],
  facepalmReach: [
    [239, 77], [104, 226], [431, 228], [292, 206],
    [183, 308], [266, 305], [336, 304], [297, 348], [296, 373],
    [149, 370], [124, 486], [288, 493], [359, 384], [235, 414], [316, 404], [271, 445],
  ],
  facepalm: [
    [239, 77], [104, 226], [431, 228], [292, 207],
    [183, 309], [263, 306], [337, 304], [297, 349], [296, 374],
    [149, 370], [124, 486], [288, 493], [348, 304], [235, 414], [317, 404], [272, 445],
  ],
  headphoneGrab: [
    [256, 75], [75, 225], [405, 217], [261, 182],
    [158, 310], [252, 284], [326, 280], [291, 335], [288, 369],
    [149, 369], [121, 492], [206, 420], [344, 416], [237, 410], [314, 410], [270, 447],
  ],
  headphonesRaising: [
    [249, 71], [68, 219], [405, 210], [260, 183],
    [162, 312], [252, 284], [325, 281], [291, 335], [289, 369],
    [150, 374], [125, 470], [145, 359], [393, 353], [151, 347], [376, 335], [270, 451],
  ],
  headphoneLift: [
    [251, 69], [78, 216], [404, 207], [260, 182],
    [164, 312], [250, 292], [326, 288], [285, 337], [286, 370],
    [150, 374], [123, 457], [133, 348], [393, 344], [145, 332], [379, 324], [268, 447],
  ],
  headphonesRelease: [
    [251, 75], [70, 217], [409, 202], [260, 185],
    [165, 306], [247, 292], [332, 282], [303, 329], [281, 368],
    [156, 372], [129, 477], [174, 398], [360, 446], [151, 318], [380, 298], [272, 450],
  ],
  headphoneDance: [
    [251, 75], [69, 220], [407, 202], [260, 185],
    [165, 306], [248, 290], [327, 280], [303, 327], [279, 365],
    [156, 373], [134, 479], [185, 395], [350, 495], [152, 315], [382, 296], [272, 450],
  ],
};

const pinRadii = [115, 113, 112, 94, 71, 55, 51, 57, 74, 89, 81, 58, 57, 65, 63, 71];

function displacementGrid(from, to, amount, camera, movePoint) {
  const { width, height, sourceScale } = camera;
  const points = landmarks[from.pose].map((start, i) => {
    const a = movePoint(start, from);
    const b = movePoint(landmarks[to.pose][i], to);
    const dx = (b[0] - a[0]) / sourceScale;
    const dy = (b[1] - a[1]) / sourceScale;
    const [x, y] = camera.toFrame(a);
    const radius = Math.max(pinRadii[i] / sourceScale, Math.hypot(dx, dy) * 0.8);
    return { x: x + dx * amount, y: y + dy * amount, dx, dy, radius };
  });

  const step = 6;
  const columns = Math.floor((width - 1) / step) + 2;
  const rows = Math.floor((height - 1) / step) + 2;
  const horizontal = new Float32Array(columns * rows);
  const vertical = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      let dx = 0;
      let dy = 0;
      let weight = 0.35;
      for (const pin of points) {
        const distance = ((column * step - pin.x) ** 2 + (row * step - pin.y) ** 2) / (pin.radius ** 2);
        if (distance >= 1) continue;
        const influence = (1 - distance) ** 2 / (0.07 + distance);
        weight += influence;
        dx += pin.dx * influence;
        dy += pin.dy * influence;
      }
      const divisor = Math.max(weight, Math.hypot(dx, dy) / 42);
      horizontal[index] = dx / divisor;
      vertical[index] = dy / divisor;
    }
  }
  return { step, columns, horizontal, vertical };
}

function interpolateField(field, index, columns, x, y) {
  return (field[index] * (1 - x) + field[index + 1] * x) * (1 - y) +
    (field[index + columns] * (1 - x) + field[index + columns + 1] * x) * y;
}

function morphPoses(cel, before, after, amount, camera, movePoint, sample) {
  const { width, height, motionWeights } = camera;
  const { step, columns, horizontal, vertical } = displacementGrid(before, after, amount, camera, movePoint);
  const source = { width, height, rgba: cel };
  const output = Buffer.alloc(cel.length);
  // Warp the selected drawing toward the interpolated feature positions.
  const travel = amount < 0.5 ? amount : amount - 1;
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / step);
    const withinY = y / step - row;
    for (let x = 0; x < width; x++) {
      const column = Math.floor(x / step);
      const gridIndex = row * columns + column;
      const withinX = x / step - column;
      const pixel = y * width + x;
      const limit = motionWeights[pixel];
      const dx = interpolateField(horizontal, gridIndex, columns, withinX, withinY) * limit;
      const dy = interpolateField(vertical, gridIndex, columns, withinX, withinY) * limit;
      const index = pixel * 4;
      sample(source, x - travel * dx, y - travel * dy, output, index);
    }
  }
  return output;
}

module.exports = morphPoses;
