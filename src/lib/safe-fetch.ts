import dns from 'node:dns/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import https, { type RequestOptions } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

export const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
export const DEFAULT_TOTAL_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_REDIRECTS = 3;

const NETWORK_ERROR_MESSAGE =
  'Failed to fetch contact import URL: network error.';

export type LookupEntry = { address: string; family: number };

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<LookupEntry[]>;

export type HttpsRequestFn = (
  url: URL,
  options: RequestOptions,
  callback?: (res: IncomingMessage) => void,
) => ClientRequest;

export interface SafeFetchOptions {
  maxBytes?: number;
  connectTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxRedirects?: number;
  lookup?: DnsLookupFn;
  request?: HttpsRequestFn;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function parseIpv4(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(0|[1-9]\d*)$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function cidrV4(base: string, prefixLen: number): readonly [number, number] {
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  const parsed = parseIpv4(base);
  if (parsed === null) {
    throw new Error(`Invalid IPv4 CIDR base: ${base}`);
  }
  return [(parsed & mask) >>> 0, mask] as const;
}

const BLOCKED_IPV4_RANGES: ReadonlyArray<readonly [number, number]> = [
  cidrV4('0.0.0.0', 8),
  cidrV4('10.0.0.0', 8),
  cidrV4('100.64.0.0', 10),
  cidrV4('127.0.0.0', 8),
  cidrV4('169.254.0.0', 16),
  cidrV4('172.16.0.0', 12),
  cidrV4('192.0.0.0', 24),
  cidrV4('192.0.2.0', 24),
  cidrV4('192.88.99.0', 24),
  cidrV4('192.168.0.0', 16),
  cidrV4('198.18.0.0', 15),
  cidrV4('198.51.100.0', 24),
  cidrV4('203.0.113.0', 24),
  cidrV4('224.0.0.0', 4),
  cidrV4('240.0.0.0', 4),
];

function isBlockedIpv4Int(ipv4: number): boolean {
  return BLOCKED_IPV4_RANGES.some(
    ([network, mask]) => (ipv4 & mask) >>> 0 === network,
  );
}

function parseIpv6GroupList(
  part: string,
  allowIpv4Tail: boolean,
): number[] | null {
  if (part === '') return [];
  const rawSegments = part.split(':');
  const groups: number[] = [];

  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    if (allowIpv4Tail && i === rawSegments.length - 1 && seg.includes('.')) {
      const ipv4 = parseIpv4(seg);
      if (ipv4 === null) return null;
      groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
    groups.push(Number.parseInt(seg, 16));
  }

  return groups;
}

function parseIpv6(ip: string): number[] | null {
  const zoneIdx = ip.indexOf('%');
  const normalized = (zoneIdx === -1 ? ip : ip.slice(0, zoneIdx)).toLowerCase();
  if (!normalized) return null;

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  if (halves.length === 1) {
    const groups = parseIpv6GroupList(halves[0], true);
    if (!groups || groups.length !== 8) return null;
    return groups;
  }

  const left = parseIpv6GroupList(halves[0], false);
  const right = parseIpv6GroupList(halves[1], true);
  if (!left || !right) return null;

  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6Groups(w: number[]): boolean {
  if (
    w[0] === 0 &&
    w[1] === 0 &&
    w[2] === 0 &&
    w[3] === 0 &&
    w[4] === 0 &&
    w[5] === 0xffff
  ) {
    return isBlockedIpv4Int(((w[6] << 16) | w[7]) >>> 0);
  }

  if ((w[0] & 0xe000) !== 0x2000) {
    return true;
  }

  if (w[0] === 0x2001 && w[1] < 0x0200) {
    return true;
  }

  if (w[0] === 0x2001 && w[1] === 0x0db8) {
    return true;
  }

  if (w[0] === 0x2002) {
    return true;
  }

  if (w[0] === 0x3fff && w[1] < 0x1000) {
    return true;
  }

  return false;
}

export function isBlockedIp(address: string): boolean {
  const stripped =
    address.startsWith('[') && address.endsWith(']')
      ? address.slice(1, -1)
      : address;

  const ipv4 = parseIpv4(stripped);
  if (ipv4 !== null) {
    return isBlockedIpv4Int(ipv4);
  }

  const ipv6 = parseIpv6(stripped);
  if (ipv6 !== null) {
    return isBlockedIpv6Groups(ipv6);
  }

  return true;
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

function stripZone(address: string): string {
  const idx = address.indexOf('%');
  return idx === -1 ? address : address.slice(0, idx);
}

function toAbortError(signal: AbortSignal, fallbackTimeoutMs?: number): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  if (fallbackTimeoutMs !== undefined) {
    return new Error(`Request timed out after ${fallbackTimeoutMs}ms.`);
  }
  return new Error('Request timed out.');
}

async function lookupWithAbort(
  lookup: DnsLookupFn,
  hostname: string,
  signal: AbortSignal,
): Promise<LookupEntry[]> {
  if (signal.aborted) {
    throw toAbortError(signal);
  }

  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(toAbortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
  });

  const lookupPromise = Promise.resolve().then(() =>
    lookup(hostname, { all: true, verbatim: true }),
  );
  lookupPromise.catch(() => {});

  try {
    return await Promise.race([lookupPromise, abortPromise]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

async function validateAndResolveUrl(
  rawUrl: string,
  lookup: DnsLookupFn,
  signal: AbortSignal,
): Promise<{ url: URL; records: LookupEntry[] }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported URL protocol "${parsed.protocol}". Only HTTPS URLs are allowed.`,
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('URLs with embedded credentials are not allowed.');
  }

  if (!parsed.hostname) {
    throw new Error('URL must include a hostname.');
  }

  const unbracketed = stripBrackets(parsed.hostname);
  const withoutZone = stripZone(unbracketed);

  if (parsed.hostname.startsWith('[') || isIP(withoutZone) !== 0) {
    if (isBlockedIp(unbracketed)) {
      throw new Error('Blocked request to non-public IP address.');
    }
    return {
      url: parsed,
      records: [{ address: withoutZone, family: isIP(withoutZone) }],
    };
  }

  if (unbracketed.endsWith('.')) {
    throw new Error('Hostnames with trailing dots are not allowed.');
  }

  const normalizedHost = unbracketed.toLowerCase();
  if (
    !normalizedHost ||
    normalizedHost === 'localhost' ||
    normalizedHost.endsWith('.localhost')
  ) {
    throw new Error('Blocked request to non-public host.');
  }

  let records: LookupEntry[];
  try {
    records = await lookupWithAbort(lookup, normalizedHost, signal);
  } catch (err) {
    if (signal.aborted) {
      throw err;
    }
    throw new Error(`Unable to resolve hostname "${normalizedHost}".`);
  }

  if (!records || records.length === 0) {
    throw new Error(`Unable to resolve hostname "${normalizedHost}".`);
  }

  const validatedRecords: LookupEntry[] = [];
  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new Error('Blocked request to non-public IP address.');
    }
    const detectedFamily = isIP(stripZone(record.address));
    validatedRecords.push({
      address: record.address,
      family: detectedFamily !== 0 ? detectedFamily : record.family,
    });
  }

  return { url: parsed, records: validatedRecords };
}

function createPinnedLookup(records: LookupEntry[]): LookupFunction {
  return (_hostname, options, callback) => {
    const requestedFamily =
      typeof options === 'object' && options ? options.family : undefined;
    const family =
      requestedFamily === 4 || requestedFamily === 'IPv4'
        ? 4
        : requestedFamily === 6 || requestedFamily === 'IPv6'
          ? 6
          : 0;
    const matched =
      family === 4 || family === 6
        ? records.filter((record) => record.family === family)
        : records;

    if (matched.length === 0) {
      const err: NodeJS.ErrnoException = new Error('No matching DNS records.');
      err.code = 'ENOTFOUND';
      process.nextTick(() => callback(err, ''));
      return;
    }

    if (typeof options === 'object' && options?.all) {
      const all = matched.map((record) => ({
        address: record.address,
        family: record.family,
      }));
      process.nextTick(() => callback(null, all));
      return;
    }

    const first = matched[0];
    process.nextTick(() => callback(null, first.address, first.family));
  };
}

function sendHttpsRequest(
  requestFn: HttpsRequestFn,
  url: URL,
  records: LookupEntry[],
  connectSignal: AbortSignal,
  totalSignal: AbortSignal,
): Promise<{ req: ClientRequest; res: IncomingMessage }> {
  return new Promise((resolve, reject) => {
    if (totalSignal.aborted) {
      reject(toAbortError(totalSignal));
      return;
    }
    if (connectSignal.aborted) {
      reject(toAbortError(connectSignal));
      return;
    }

    let settled = false;
    let req: ClientRequest;

    const cleanup = () => {
      connectSignal.removeEventListener('abort', onConnectAbort);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onConnectAbort = () => {
      req?.destroy();
      finishReject(toAbortError(connectSignal));
    };

    connectSignal.addEventListener('abort', onConnectAbort, { once: true });

    try {
      req = requestFn(
        url,
        {
          method: 'GET',
          agent: false,
          lookup: createPinnedLookup(records),
          headers: {
            'Accept-Encoding': 'identity',
          },
          signal: totalSignal,
        },
        (res) => {
          res.on('error', () => {});
          if (settled) {
            res.destroy();
            return;
          }
          settled = true;
          cleanup();
          resolve({ req, res });
        },
      );
    } catch {
      finishReject(new Error(NETWORK_ERROR_MESSAGE));
      return;
    }

    req.on('error', () => {
      if (totalSignal.aborted) {
        finishReject(toAbortError(totalSignal));
        return;
      }
      if (connectSignal.aborted) {
        finishReject(toAbortError(connectSignal));
        return;
      }
      finishReject(new Error(NETWORK_ERROR_MESSAGE));
    });

    try {
      req.end();
    } catch {
      req.destroy();
      finishReject(new Error(NETWORK_ERROR_MESSAGE));
    }
  });
}

function toArrayBufferUint8Array(
  chunk: Buffer | Uint8Array | string,
): Uint8Array<ArrayBuffer> {
  if (typeof chunk === 'string') {
    return new TextEncoder().encode(chunk);
  }
  if (chunk.buffer instanceof ArrayBuffer) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  const copy = new Uint8Array(new ArrayBuffer(chunk.byteLength));
  copy.set(chunk);
  return copy;
}

function readBoundedChunks(
  req: ClientRequest,
  res: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>[]> {
  const rawContentLength = res.headers['content-length'];
  const contentLengthHeader = Array.isArray(rawContentLength)
    ? rawContentLength[0]
    : rawContentLength;

  if (
    contentLengthHeader !== undefined &&
    /^\d+$/.test(contentLengthHeader.trim())
  ) {
    const declaredLength = Number(contentLengthHeader.trim());
    if (!Number.isFinite(declaredLength) || declaredLength > maxBytes) {
      res.destroy();
      req.destroy();
      return Promise.reject(
        new Error(
          `Response exceeds maximum allowed size of ${maxBytes} bytes.`,
        ),
      );
    }
  }

  if (signal.aborted) {
    res.destroy();
    req.destroy();
    return Promise.reject(toAbortError(signal));
  }

  if (res.errored || res.readableAborted || res.destroyed || res.closed) {
    if (res.complete && !res.errored && !res.readableAborted) {
      return Promise.resolve([]);
    }
    res.destroy();
    req.destroy();
    return Promise.reject(new Error(NETWORK_ERROR_MESSAGE));
  }

  return new Promise<Uint8Array<ArrayBuffer>[]>((resolve, reject) => {
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
      res.removeListener('data', onData);
      res.removeListener('end', onEnd);
      res.removeListener('error', onError);
      res.removeListener('close', onClose);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      res.destroy();
      req.destroy();
      reject(err);
    };

    const onAbort = () => {
      fail(toAbortError(signal));
    };

    const onData = (chunk: Buffer | Uint8Array | string) => {
      if (settled) return;
      if (signal.aborted) {
        fail(toAbortError(signal));
        return;
      }

      const bytes = toArrayBufferUint8Array(chunk);
      totalBytes += bytes.byteLength;
      if (totalBytes > maxBytes) {
        fail(
          new Error(
            `Response exceeds maximum allowed size of ${maxBytes} bytes.`,
          ),
        );
        return;
      }

      chunks.push(bytes);
    };

    const onEnd = () => {
      if (settled) return;
      if (signal.aborted) {
        fail(toAbortError(signal));
        return;
      }
      if (res.complete === false) {
        fail(new Error(NETWORK_ERROR_MESSAGE));
        return;
      }
      settled = true;
      cleanup();
      resolve(chunks);
    };

    const onError = () => {
      if (signal.aborted) {
        fail(toAbortError(signal));
        return;
      }
      fail(new Error(NETWORK_ERROR_MESSAGE));
    };

    const onClose = () => {
      if (settled) return;
      if (signal.aborted) {
        fail(toAbortError(signal));
        return;
      }
      fail(new Error(NETWORK_ERROR_MESSAGE));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    res.on('data', onData);
    res.on('end', onEnd);
    res.on('error', onError);
    res.on('close', onClose);
  });
}

export async function safeFetchChunks(
  url: string,
  options: SafeFetchOptions = {},
): Promise<Uint8Array<ArrayBuffer>[]> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const connectTimeoutMs =
    options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const lookup = options.lookup ?? dns.lookup;
  const requestFn = options.request ?? https.request;

  const totalController = new AbortController();
  const totalTimer = setTimeout(() => {
    totalController.abort(
      new Error(`Request timed out after ${totalTimeoutMs}ms.`),
    );
  }, totalTimeoutMs);

  let currentUrl = url;

  try {
    for (let redirects = 0; ; redirects++) {
      if (totalController.signal.aborted) {
        throw toAbortError(totalController.signal, totalTimeoutMs);
      }

      const hopController = new AbortController();
      const onTotalAbort = () => {
        hopController.abort(totalController.signal.reason);
      };
      totalController.signal.addEventListener('abort', onTotalAbort, {
        once: true,
      });
      const connectTimer = setTimeout(() => {
        hopController.abort(
          new Error(`Request timed out after ${connectTimeoutMs}ms.`),
        );
      }, connectTimeoutMs);

      let validatedUrl: URL;
      let req: ClientRequest;
      let res: IncomingMessage;

      try {
        const resolved = await validateAndResolveUrl(
          currentUrl,
          lookup,
          hopController.signal,
        );
        validatedUrl = resolved.url;

        const response = await sendHttpsRequest(
          requestFn,
          validatedUrl,
          resolved.records,
          hopController.signal,
          totalController.signal,
        );
        req = response.req;
        res = response.res;
      } finally {
        clearTimeout(connectTimer);
        totalController.signal.removeEventListener('abort', onTotalAbort);
      }

      const statusCode = res.statusCode;
      if (statusCode === undefined) {
        res.destroy();
        req.destroy();
        throw new Error(NETWORK_ERROR_MESSAGE);
      }

      if (REDIRECT_STATUSES.has(statusCode)) {
        res.destroy();
        req.destroy();

        const rawLocation = res.headers.location;
        const location = Array.isArray(rawLocation)
          ? rawLocation[0]
          : rawLocation;
        if (!location?.trim()) {
          throw new Error('Redirect response missing Location header.');
        }

        if (redirects >= maxRedirects) {
          throw new Error(`Too many redirects (maximum ${maxRedirects}).`);
        }

        try {
          currentUrl = new URL(location, validatedUrl).toString();
        } catch {
          throw new Error('Invalid redirect Location URL.');
        }
        continue;
      }

      if (statusCode < 200 || statusCode >= 300) {
        res.destroy();
        req.destroy();
        const statusText = res.statusMessage ? ` ${res.statusMessage}` : '';
        throw new Error(`Failed to fetch URL (${statusCode}${statusText}).`);
      }

      return await readBoundedChunks(
        req,
        res,
        maxBytes,
        totalController.signal,
      );
    }
  } finally {
    clearTimeout(totalTimer);
  }
}
