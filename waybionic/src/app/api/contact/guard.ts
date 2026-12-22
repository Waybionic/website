import { isIP } from "node:net";

const MAX_BODY_BYTES = 16 * 1024;
const WINDOW_MS = 10 * 60 * 1000;
const NETWORK_LIMIT = 5;
const GLOBAL_LIMIT = 50;

export const RETRY_AFTER_SECONDS = WINDOW_MS / 1000;

const siteOrigins = ["https://www.waybionic.com", "https://waybionic.com"];
const localOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/** Browsers send Origin on every POST, so a missing header is refused too. */
export function isAllowedOrigin(origin: string | null) {
  if (!origin) return false;
  if (siteOrigins.includes(origin)) return true;
  return process.env.NODE_ENV !== "production" && localOrigin.test(origin);
}

/** Reads the body as text, or returns null as soon as it exceeds the size cap. */
export async function readLimitedBody(request: Request) {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

/** Groups an address for rate limiting: a full IPv4 address, or an IPv6 /64. */
function networkKey(ip: string | null) {
  const address = ip?.trim().split("%")[0] ?? "";
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped && isIP(mapped)) return mapped;
  if (isIP(address) === 4) return address;
  if (isIP(address) !== 6) return "unknown";

  // The URL parser normalizes case, leading zeros and embedded IPv4.
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const start = head ? head.split(":") : [];
  const end = tail ? tail.split(":") : [];
  const zeros = Array<string>(8 - start.length - end.length).fill("0");
  return [...start, ...zeros, ...end].slice(0, 4).join(":");
}

// The site runs as one Node process, so memory is enough. GLOBAL_LIMIT also bounds this list.
let accepted: { network: string; at: number }[] = [];

/** Records a submission and returns true, or returns false when a limit is reached. */
export function takeSubmissionSlot(request: Request) {
  const network = networkKey(request.headers.get("cf-connecting-ip"));
  const now = Date.now();
  accepted = accepted.filter((entry) => now - entry.at < WINDOW_MS);
  if (accepted.length >= GLOBAL_LIMIT) return false;
  if (accepted.filter((entry) => entry.network === network).length >= NETWORK_LIMIT) return false;
  accepted.push({ network, at: now });
  return true;
}
