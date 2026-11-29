const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const renderFrames = require('./render-frames.cjs');
const encodeGif = require('./encode-gif.cjs');
const { windowFrame, guaranaCan } = require('./prompts.json');

const animation = {
  width: 410,
  height: 338,
  frameCount: 270,
  framesPerSecond: 15,
};

function indexFrames(rawPath, indexedPath) {
  const paletteFilters = [
    '[0:v]split[original][for_palette]',
    '[for_palette]palettegen=max_colors=224:reserve_transparent=1:stats_mode=full[palette]',
    '[original][palette]paletteuse=dither=bayer:bayer_scale=5:alpha_threshold=120:diff_mode=rectangle',
  ].join(';');
  const result = spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-filter_complex_threads', '1',
    '-f', 'rawvideo', '-pixel_format', 'rgba',
    '-video_size', animation.width + 'x' + animation.height,
    '-framerate', String(animation.framesPerSecond), '-i', rawPath,
    '-filter_complex', paletteFilters, '-pix_fmt', 'pal8', '-f', 'rawvideo', indexedPath,
  ], { stdio: 'inherit' });

  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('FFmpeg could not index the animation frames.');
}

function buildGif(outputPath) {
  if (fs.existsSync(outputPath)) throw new Error('Output already exists: ' + outputPath);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dudurpp-avatar-'));
  const rawFrames = path.join(work, 'frames.rgba');
  const indexedFrames = path.join(work, 'frames.pal8');
  const preview = path.join(work, 'coding-avatar.gif');
  try {
    const pose = name => path.join(__dirname, 'poses', name + '.png');
    const posePaths = {
      typing: pose('typing'),
      facepalmAnticipation: pose('facepalm-anticipation'),
      facepalmReach: pose('facepalm-reach'),
      facepalm: pose('facepalm'),
      headphoneGrab: pose('headphones-grab'),
      headphonesRaising: pose('headphones-raising'),
      headphoneLift: pose('headphones-lift'),
      headphonesRelease: pose('headphones-release'),
      headphoneDance: pose('headphones-dance'),
    };
    const windowPath = path.join(__dirname, 'window-frame.png');
    const canPath = path.join(__dirname, 'guarana-can.png');
    renderFrames({ posePaths, windowPath, canPath }, rawFrames, animation);
    indexFrames(rawFrames, indexedFrames);
    const comment = "Window frame and Guaraná can generated with OpenAI's built-in image generator.\n" +
      "Window frame\n" + windowFrame + "\nGuaraná can\n" + guaranaCan;
    fs.writeFileSync(preview, encodeGif(fs.readFileSync(indexedFrames), animation, comment));
    fs.copyFileSync(preview, outputPath, fs.constants.COPYFILE_EXCL);
    console.log('Saved ' + outputPath);
  } finally {
    for (const file of [rawFrames, indexedFrames, preview]) fs.rmSync(file, { force: true });
    fs.rmdirSync(work);
  }
}

const args = process.argv.slice(2);
if (args.length !== 1) {
  console.error('Usage: node assets/source/build-gif.cjs <output.gif>');
  process.exitCode = 1;
} else {
  buildGif(path.resolve(args[0]));
}
