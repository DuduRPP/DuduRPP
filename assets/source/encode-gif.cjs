function logicalScreen(width, height, transparent) {
  const header = Buffer.alloc(13);
  header.write('GIF89a', 0, 'ascii');
  header.writeUInt16LE(width, 6);
  header.writeUInt16LE(height, 8);
  header[10] = 0xF7;
  header[11] = transparent;
  return header;
}

function lzw(indices) {
  const reset = 256, end = 257;
  const dict = new Map();
  let next = end + 1, bits = 9;
  let reservoir = 0, occupied = 0;
  const result = [];
  function emit(code) {
    reservoir |= code << occupied;
    occupied += bits;
    while (occupied >= 8) {
      result.push(reservoir & 255);
      reservoir >>>= 8;
      occupied -= 8;
    }
  }
  emit(reset);
  let prefix = indices[0];
  for (let position = 1; position < indices.length; position++) {
    const symbol = indices[position];
    const key = (prefix << 8) | symbol;
    const known = dict.get(key);
    if (known !== undefined) {
      prefix = known;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (bits < 12 && next > (1 << bits)) bits++;
    } else {
      emit(reset);
      dict.clear();
      next = end + 1;
      bits = 9;
    }
    prefix = symbol;
  }
  emit(prefix);
  if (bits < 12 && next === (1 << bits)) bits++;
  emit(end);
  if (occupied) result.push(reservoir & 255);
  return Buffer.from(result);
}

function writeImage(chunks, rect, indices, delay, transparent, disposal) {
  const disposalAndTransparency = (disposal << 2) | 1;
  const control = Buffer.from([0x21, 0xF9, 4, disposalAndTransparency, 0, 0, transparent, 0]);
  control.writeUInt16LE(delay, 4);
  const descriptor = Buffer.alloc(11);
  descriptor[0] = 0x2C;
  descriptor.writeUInt16LE(rect.x, 1);
  descriptor.writeUInt16LE(rect.y, 3);
  descriptor.writeUInt16LE(rect.w, 5);
  descriptor.writeUInt16LE(rect.h, 7);
  descriptor[10] = 8;
  chunks.push(control, descriptor);
  const payload = lzw(indices);
  for (let offset = 0; offset < payload.length; offset += 255) {
    const block = payload.subarray(offset, offset + 255);
    chunks.push(Buffer.from([block.length]), block);
  }
  chunks.push(Buffer.from([0]));
}

function frameUpdate(current, previous, next, width, height, transparent, first) {
  const needsErase = current.some((pixel, index) => pixel !== transparent && next[index] === transparent);
  const canRestore = needsErase && !first && previous.every((pixel, index) => pixel === transparent || next[index] !== transparent);
  const disposal = needsErase ? (canRestore ? 3 : 2) : 1;
  let left = width, right = -1, top = height, bottom = -1;
  for (let i = 0; i < current.length; i++) {
    const pixel = current[i];
    const disappears = disposal === 2 && pixel !== transparent && next[i] === transparent;
    if (pixel === previous[i] && !disappears) continue;
    if (pixel === transparent) throw new Error('A previous frame left behind a visible pixel.');
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }

  // A full first image redraws the scene after each repeat.
  if (first) return { rect: { x: 0, y: 0, w: width, h: height }, indices: current, disposal };
  if (right < left) {
    return { rect: { x: 0, y: 0, w: 1, h: 1 }, indices: Buffer.from([transparent]), disposal };
  }

  const rect = { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
  const indices = Buffer.alloc(rect.w * rect.h, transparent);
  for (let row = 0; row < rect.h; row++) {
    const offset = (rect.y + row) * width + rect.x;
    for (let col = 0; col < rect.w; col++) {
      const i = offset + col;
      if (current[i] !== previous[i]) indices[row * rect.w + col] = current[i];
    }
  }
  return { rect, indices, disposal };
}

function writeComment(chunks, comment) {
  const description = Buffer.from(comment, 'utf8');
  chunks.push(Buffer.from([0x21, 0xFE]));
  for (let offset = 0; offset < description.length; offset += 255) {
    const block = description.subarray(offset, offset + 255);
    chunks.push(Buffer.from([block.length]), block);
  }
  chunks.push(Buffer.from([0]));
}

function encodeGif(indexed, { width, height, frameCount, framesPerSecond }, comment) {
  const pixelsPerFrame = width * height;
  const stride = pixelsPerFrame + 1024;
  if (indexed.length !== frameCount * stride) {
    throw new Error('The indexed video has the wrong frame count or a partial frame.');
  }

  const palette = indexed.subarray(pixelsPerFrame, stride);
  const paletteRgb = Buffer.alloc(256 * 3);
  const transparencyIndices = [];
  for (let i = 0; i < 256; i++) {
    paletteRgb[i * 3] = palette[i * 4 + 2];
    paletteRgb[i * 3 + 1] = palette[i * 4 + 1];
    paletteRgb[i * 3 + 2] = palette[i * 4];
    if (palette[i * 4 + 3] === 0) transparencyIndices.push(i);
  }
  if (transparencyIndices.length !== 1) throw new Error('Expected one transparent palette entry.');
  const transparent = transparencyIndices[0];

  const loopingExtension = Buffer.concat([
    Buffer.from([0x21, 0xFF, 11]), Buffer.from('NETSCAPE2.0', 'ascii'), Buffer.from([3, 1, 0, 0, 0]),
  ]);
  const chunks = [logicalScreen(width, height, transparent), paletteRgb, loopingExtension];
  let previous = Buffer.alloc(pixelsPerFrame, transparent);
  for (let frame = 0; frame < frameCount; frame++) {
    const offset = frame * stride;
    if (!palette.equals(indexed.subarray(offset + pixelsPerFrame, offset + stride))) {
      throw new Error('The palette changed between frames.');
    }
    const current = indexed.subarray(offset, offset + pixelsPerFrame);
    const nextOffset = ((frame + 1) % frameCount) * stride;
    const next = indexed.subarray(nextOffset, nextOffset + pixelsPerFrame);
    const { rect, indices, disposal } = frameUpdate(current, previous, next, width, height, transparent, frame === 0);
    const delay = Math.round((frame + 1) * 100 / framesPerSecond) - Math.round(frame * 100 / framesPerSecond);
    writeImage(chunks, rect, indices, delay, transparent, disposal);

    // Restore-to-previous keeps the pre-frame canvas available for the next draw.
    if (disposal === 3) continue;
    previous = current;
    if (disposal === 2) {
      previous = Buffer.from(current);
      for (let row = 0; row < rect.h; row++) {
        const start = (rect.y + row) * width + rect.x;
        previous.fill(transparent, start, start + rect.w);
      }
    }
  }
  writeComment(chunks, comment);
  chunks.push(Buffer.from([0x3B]));
  return Buffer.concat(chunks);
}

module.exports = encodeGif;
