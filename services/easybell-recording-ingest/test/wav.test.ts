import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import {
  MAX_AUDIO_SECONDS,
  parsePcm16StereoWavHeader,
  WavValidationError,
  WavValidator,
} from "../src/wav.js";

function wav(dataBytes: number, options: { channels?: number; sampleRate?: number } = {}): Buffer {
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(options.channels ?? 2, 22);
  buffer.writeUInt32LE(options.sampleRate ?? 16_000, 24);
  buffer.writeUInt32LE(64_000, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

test("validates a complete stereo 16 kHz PCM16 WAV", async () => {
  const input = wav(64_000);
  const validator = new WavValidator();
  validator.resume();
  await pipeline(Readable.from([input.subarray(0, 21), input.subarray(21)]), validator);
  assert.equal(validator.result.durationSeconds, 1);
  assert.equal(validator.result.byteLength, input.length);
  assert.match(validator.result.sha256, /^[a-f0-9]{64}$/);
});

test("rejects unsupported channels and truncated data", async () => {
  assert.throws(() => parsePcm16StereoWavHeader(wav(4, { channels: 1 })), WavValidationError);
  const validator = new WavValidator();
  validator.resume();
  await assert.rejects(pipeline(Readable.from([wav(64).subarray(0, 50)]), validator), /size_mismatch/);
});

test("enforces the one-hour duration limit from the PCM data size", () => {
  const exact = wav(0);
  exact.writeUInt32LE(64_000 * MAX_AUDIO_SECONDS + 36, 4);
  exact.writeUInt32LE(64_000 * MAX_AUDIO_SECONDS, 40);
  assert.equal(parsePcm16StereoWavHeader(exact)?.durationSeconds, MAX_AUDIO_SECONDS);

  const over = Buffer.from(exact);
  over.writeUInt32LE(64_000 * MAX_AUDIO_SECONDS + 4 + 36, 4);
  over.writeUInt32LE(64_000 * MAX_AUDIO_SECONDS + 4, 40);
  assert.throws(() => parsePcm16StereoWavHeader(over), /duration_limit/);
});

test("tells an empty recording apart from a malformed one and tolerates a trailing partial frame", async () => {
  assert.throws(() => parsePcm16StereoWavHeader(wav(0)), /empty_audio_data/);
  assert.throws(() => parsePcm16StereoWavHeader(wav(2)), /invalid_audio_data/);
  // 64,002 bytes: one second of frames plus two stray bytes. The duration counts whole frames.
  const unaligned = wav(64_002);
  const validator = new WavValidator();
  validator.resume();
  await pipeline(Readable.from([unaligned]), validator);
  assert.equal(validator.result.durationSeconds, 1);
  assert.equal(validator.result.byteLength, unaligned.length);
});
