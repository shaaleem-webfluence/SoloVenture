import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "dist");
const maxAssetBytes = 25 * 1024 * 1024;
const targetBytes = 24 * 1024 * 1024;
const gallerySource = join(root, "public", "videos", "swift-gallery-faststart.mp4");
const galleryOutput = join(output, "public", "videos", "swift-gallery-faststart.mp4");
const require = createRequire(import.meta.url);
let bundledFfmpeg = null;
try { bundledFfmpeg = require("ffmpeg-static"); } catch { /* an installed system FFmpeg may still be used */ }

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
for (const file of ["index.html", "rent.html"]) cpSync(join(root, file), join(output, file));
cpSync(join(root, "admin"), join(output, "admin"), { recursive: true });
cpSync(join(root, "public"), join(output, "public"), {
  recursive: true,
  filter: (path) => !path.endsWith("swift-gallery.mp4"),
});

if (statSync(gallerySource).size > maxAssetBytes) {
  const ffmpeg = process.env.FFMPEG_PATH || bundledFfmpeg || "ffmpeg";
  let encoded = false;
  for (const crf of [25, 27, 29, 31]) {
    const result = spawnSync(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-nostats", "-y", "-i", gallerySource,
      "-map", "0:v:0", "-map", "0:a?",
      "-vf", "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v", "libx264", "-preset", "slow", "-crf", String(crf),
      "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart",
      galleryOutput,
    ], { stdio: "inherit", windowsHide: true });
    if (result.error) {
      rmSync(output, { recursive: true, force: true });
      throw new Error(`FFmpeg is required to fit the Swift gallery video under Pages' 25 MiB asset limit. Install FFmpeg or set FFMPEG_PATH. Details: ${result.error.message}`);
    }
    if (result.status === 0 && existsSync(galleryOutput) && statSync(galleryOutput).size <= targetBytes) {
      encoded = true;
      break;
    }
    if (existsSync(galleryOutput)) rmSync(galleryOutput);
  }
  if (!encoded) {
    rmSync(output, { recursive: true, force: true });
    throw new Error("The Swift gallery video could not be compressed below 24 MiB. Do not deploy this build; use R2 or review a smaller encoding profile.");
  }
  console.log(`Compressed Swift gallery video to ${(statSync(galleryOutput).size / 1024 / 1024).toFixed(2)} MiB.`);
}

function visit(directory) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) visit(path);
    else if (statSync(path).size > maxAssetBytes) throw new Error(`Pages asset exceeds 25 MiB: ${path}`);
  }
}
visit(output);

console.log(`Built Pages assets in ${output}`);
