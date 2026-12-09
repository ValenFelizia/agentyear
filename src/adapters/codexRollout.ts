import zlib from "node:zlib";
import { Decompress } from "fzstd";

const MiB = 1024 * 1024;

export interface RolloutLimits {
  readonly maxCompressedBytes: number;
  readonly maxDecodedBytes: number;
  readonly maxRecordBytes: number;
}

// Codex archives compress JSONL roughly 5-10x, and its largest real sessions
// stay in the tens of MiB decoded, with single records (inline images, long
// tool output) of a few MiB. These bounds sit an order of magnitude above that.
export const ROLLOUT_LIMITS: RolloutLimits = {
  maxCompressedBytes: 128 * MiB,
  maxDecodedBytes: 512 * MiB,
  maxRecordBytes: 64 * MiB,
};

export class RolloutLimitError extends Error {
  constructor(what: string, limitBytes: number) {
    const limit = limitBytes % MiB === 0 ? `${limitBytes / MiB} MiB` : `${limitBytes} bytes`;
    super(`${what} over ${limit} limit`);
  }
}

// RFC 8878 §3.1. Walk every frame header because the built-in decoder can
// return partial output for truncated and concatenated streams, and the JS
// decoder allocates each frame's whole window up front.
function readZstdFrameWindows(bytes: Buffer): { windows: number[]; skippable: boolean } | null {
  const windows: number[] = [];
  let skippable = false;
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return null;
    const magic = bytes.readUInt32LE(offset);
    if ((magic & 0xfffffff0) >>> 0 === 0x184d2a50) {
      skippable = true;
      offset += 8 + bytes.readUInt32LE(offset + 4);
      continue;
    }
    if (magic !== 0xfd2fb528) return null;
    const descriptor = bytes.readUInt8(offset + 4);
    const singleSegment = (descriptor & 0x20) !== 0;
    const sizeFlag = descriptor >>> 6;
    const contentSizeBytes = sizeFlag === 0 ? Number(singleSegment) : 1 << sizeFlag;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 0 ? 0 : 1 << (dictionaryFlag - 1);
    const checksumBytes = (descriptor & 4) === 0 ? 0 : 4;
    const contentSizeOffset = offset + 5 + Number(!singleSegment) + dictionaryBytes;
    let blockOffset = contentSizeOffset + contentSizeBytes;
    if (blockOffset > bytes.length) return null;
    if (singleSegment) {
      const contentSize = contentSizeBytes === 8
        ? Number(bytes.readBigUInt64LE(contentSizeOffset))
        : bytes.readUIntLE(contentSizeOffset, contentSizeBytes) + (contentSizeBytes === 2 ? 256 : 0);
      windows.push(contentSize);
    } else {
      const windowDescriptor = bytes.readUInt8(offset + 5);
      const base = 2 ** (10 + (windowDescriptor >>> 3));
      windows.push(base + (base / 8) * (windowDescriptor & 7));
    }
    let lastBlock = false;
    while (!lastBlock && blockOffset + 3 <= bytes.length) {
      const block = bytes.readUIntLE(blockOffset, 3);
      const blockType = (block >>> 1) & 3;
      if (blockType === 3) return null;
      blockOffset += 3 + (blockType === 1 ? 1 : block >>> 3);
      lastBlock = (block & 1) !== 0;
    }
    offset = blockOffset + checksumBytes;
    if (!lastBlock || offset > bytes.length) return null;
  }
  return windows.length > 0 ? { windows, skippable } : null;
}

const STOP = Symbol("stop");

// Streams the JS decoder so the output budget holds per block, not per file.
function decodeWithBudget(
  bytes: Buffer,
  windows: readonly number[],
  limits: RolloutLimits,
  stopAtNewline: boolean,
): Buffer {
  const budget = stopAtNewline ? limits.maxRecordBytes : limits.maxDecodedBytes;
  if (windows.some((window) => window > limits.maxDecodedBytes)) {
    throw new RolloutLimitError("zstd window", limits.maxDecodedBytes);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const decoder = new Decompress((chunk) => {
    chunks.push(chunk);
    total += chunk.length;
    if (stopAtNewline && chunk.includes(10)) throw STOP;
    if (total > budget) {
      throw new RolloutLimitError(stopAtNewline ? "first line" : "decoded rollout", budget);
    }
  });
  try {
    decoder.push(bytes, true);
  } catch (error) {
    if (error !== STOP) throw error;
  }
  return Buffer.concat(chunks, total);
}

export function decompressRollout(bytes: Buffer, limits: RolloutLimits = ROLLOUT_LIMITS): Buffer {
  const frames = readZstdFrameWindows(bytes);
  if (frames === null) throw new Error("Incomplete zstd stream");
  const { windows, skippable } = frames;
  // The built-in decoder returns nothing past a leading skippable frame.
  if (typeof zlib.zstdDecompressSync === "function" && windows.length === 1 && !skippable) {
    try {
      return zlib.zstdDecompressSync(bytes, {
        chunkSize: 256 * 1024,
        maxOutputLength: limits.maxDecodedBytes,
      });
    } catch (error) {
      if ((error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE") {
        throw new RolloutLimitError("decoded rollout", limits.maxDecodedBytes);
      }
      // Retain the existing decoder for frames the built-in cannot read.
    }
  }
  return decodeWithBudget(bytes, windows, limits, false);
}

export function decompressRolloutHeader(bytes: Buffer, limits: RolloutLimits = ROLLOUT_LIMITS): Buffer {
  const frames = readZstdFrameWindows(bytes);
  if (frames === null) throw new Error("Incomplete zstd stream");
  const content = decodeWithBudget(bytes, frames.windows, limits, true);
  const newline = content.indexOf(10);
  const header = newline === -1 ? content : content.subarray(0, newline);
  if (header.length > limits.maxRecordBytes) {
    throw new RolloutLimitError("first line", limits.maxRecordBytes);
  }
  return header;
}

// Compact records can be projected without allocating ignored JSON values.
const envelope = /^\{"timestamp":"([0-9TZ:.-]+)"(?:,"ordinal":(?:0|[1-9]\d*))?,"type":"(response_item|event_msg)","payload":\{"type":"([a-z_]+)"/;
const jsonString = /"[^"\\\x00-\x1f]*(?:\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})[^"\\\x00-\x1f]*)*"/y;
const jsonScalar = /(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;

function skipToken(pattern: RegExp, line: string, start: number): number {
  pattern.lastIndex = start;
  return pattern.test(line) ? pattern.lastIndex : -1;
}

function skipValue(line: string, start: number, depth = 0): number {
  const first = line[start];
  if (first === '"') return skipToken(jsonString, line, start);
  if (first !== "{" && first !== "[") return skipToken(jsonScalar, line, start);
  if (depth === 32) return -1;

  const end = first === "{" ? "}" : "]";
  let cursor = start + 1;
  if (line[cursor] === end) return cursor + 1;
  do {
    if (first === "{") {
      cursor = skipToken(jsonString, line, cursor);
      if (cursor < 0 || line[cursor] !== ":") return -1;
      cursor += 1;
    }
    cursor = skipValue(line, cursor, depth + 1);
    if (cursor < 0) return -1;
    if (line[cursor] === end) return cursor + 1;
  } while (line[cursor++] === ",");
  return -1;
}

type ProjectedLine = {
  timestamp: string;
  type: string;
  payload: { type: string; role?: unknown; name?: unknown; call_id?: unknown };
};

const eventTypes = new Set(["item_completed", "thread_settings_applied", "agent_message"]);
const responseTypes = new Set([
  "custom_tool_call_output",
  "function_call_output",
  "reasoning",
  "message",
  "custom_tool_call",
  "function_call",
  "compaction",
]);

function projectHeavyLine(
  line: string,
  bytes: Buffer,
  lineStart: number,
): ProjectedLine | null {
  const header = envelope.exec(line);
  if (header === null) return null;
  const [matched, timestamp, type, payloadType] = header;
  if (timestamp === undefined || type === undefined || payloadType === undefined) return null;
  if (!(type === "response_item" ? responseTypes : eventTypes).has(payloadType)) return null;

  const payload: ProjectedLine["payload"] = { type: payloadType };
  let cursor = matched.length;
  while (line[cursor] === ",") {
    const keyEnd = skipToken(jsonString, line, cursor + 1);
    if (keyEnd < 0 || line[keyEnd] !== ":") return null;
    const key: unknown = JSON.parse(line.slice(cursor + 1, keyEnd));
    if (key === "type") return null;
    const valueStart = keyEnd + 1;
    cursor = skipValue(line, valueStart);
    if (cursor < 0) return null;
    if (
      (payloadType === "message" && key === "role") ||
      ((payloadType === "custom_tool_call" || payloadType === "function_call") &&
        (key === "name" || key === "call_id"))
    ) {
      payload[key] = JSON.parse(bytes.toString("utf8", lineStart + valueStart, lineStart + cursor));
    }
  }
  if (line[cursor++] !== "}") return null;

  if (line.startsWith(',"metadata":', cursor)) {
    cursor = skipValue(line, cursor + ',"metadata":'.length);
    if (cursor < 0) return null;
  }
  if (cursor !== line.length - 1 || line[cursor] !== "}") return null;
  return { timestamp, type, payload };
}

export function parseRolloutLine(bytes: Buffer, start: number, end: number): unknown {
  if (end - start >= 1024) {
    try {
      // Latin-1 keeps byte offsets for the ASCII JSON syntax. Decode the
      // retained values as UTF-8, just as the full-line parser would.
      const projected = projectHeavyLine(bytes.toString("latin1", start, end), bytes, start);
      if (projected !== null) return projected;
    } catch {
      // Unusually large or deeply nested payloads can exceed parser limits.
    }
  }
  const line = bytes.toString("utf8", start, end).trim();
  return line.length === 0 ? null : JSON.parse(line);
}
