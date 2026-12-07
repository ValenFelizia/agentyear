import zlib from "node:zlib";
import { decompress } from "fzstd";

function isSingleZstdFrame(bytes: Buffer): boolean {
  // RFC 8878 §3.1.1. Walk the frame headers because the built-in decoder can
  // return partial output for truncated and concatenated streams.
  if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0xfd2fb528) return false;
  const descriptor = bytes.readUInt8(4);
  const singleSegment = (descriptor & 0x20) !== 0;
  const sizeFlag = descriptor >>> 6;
  const contentSizeBytes = sizeFlag === 0 ? Number(singleSegment) : 1 << sizeFlag;
  const dictionaryFlag = descriptor & 3;
  const dictionaryBytes = dictionaryFlag === 0 ? 0 : 1 << (dictionaryFlag - 1);
  const checksumBytes = (descriptor & 4) === 0 ? 0 : 4;
  let offset = 5 + Number(!singleSegment) + contentSizeBytes + dictionaryBytes;
  while (offset + 3 <= bytes.length) {
    const block = bytes.readUIntLE(offset, 3);
    const blockType = (block >>> 1) & 3;
    if (blockType === 3) return false;
    offset += 3 + (blockType === 1 ? 1 : block >>> 3);
    if ((block & 1) !== 0) return offset + checksumBytes === bytes.length;
  }
  return false;
}

export function decompressRollout(bytes: Buffer): Buffer {
  if (typeof zlib.zstdDecompressSync === "function" && isSingleZstdFrame(bytes)) {
    try {
      return zlib.zstdDecompressSync(bytes, { chunkSize: 256 * 1024 });
    } catch {
      // Retain the existing decoder for frames the built-in cannot read.
    }
  }
  const raw = decompress(bytes);
  return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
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
