import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  ClientRequest,
  IncomingHttpHeaders,
  IncomingMessage,
} from 'node:http';
import https, { type RequestOptions } from 'node:https';
import type { AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_REDIRECTS,
  DEFAULT_TOTAL_TIMEOUT_MS,
  type DnsLookupFn,
  type HttpsRequestFn,
  isBlockedIp,
  type LookupEntry,
  safeFetchChunks,
} from '../../src/lib/safe-fetch.js';

function makeLookup(table: Record<string, LookupEntry[]>): DnsLookupFn {
  return vi.fn(async (hostname) => {
    const records = table[hostname];
    if (!records) {
      throw new Error(`ENOTFOUND ${hostname}`);
    }
    return records;
  });
}

async function decodeChunks(
  chunks: Uint8Array<ArrayBuffer>[],
): Promise<string> {
  return new Blob(chunks).text();
}

interface MockResponseSpec {
  statusCode?: number;
  statusMessage?: string;
  headers?: IncomingHttpHeaders;
  body?: string | Buffer | Uint8Array | null;
  stream?: PassThrough;
  complete?: boolean;
  onRequest?: (req: ClientRequest, opts: RequestOptions, url: URL) => void;
}

class MockClientRequest extends EventEmitter {
  destroyed = false;
  ended = false;
  destroyCalls = 0;

  destroy(err?: Error): this {
    this.destroyed = true;
    this.destroyCalls++;
    if (err) {
      process.nextTick(() => this.emit('error', err));
    }
    return this;
  }

  end(): this {
    this.ended = true;
    return this;
  }
}

function makeMockResponse(spec: MockResponseSpec): PassThrough & {
  statusCode?: number;
  statusMessage?: string;
  headers: IncomingHttpHeaders;
  complete?: boolean;
} {
  const stream = spec.stream ?? new PassThrough();
  const res = stream as PassThrough & {
    statusCode?: number;
    statusMessage?: string;
    headers: IncomingHttpHeaders;
    complete?: boolean;
  };
  res.statusCode = spec.statusCode ?? 200;
  res.statusMessage = spec.statusMessage ?? '';
  res.headers = spec.headers ?? {};
  if (spec.complete !== undefined) {
    res.complete = spec.complete;
  }
  if (!spec.stream && spec.body !== undefined) {
    if (spec.body === null) {
      res.end();
    } else {
      res.end(spec.body);
    }
  }
  return res;
}

function makeRequest(
  handler: (
    url: URL,
    options: RequestOptions,
    req: MockClientRequest,
    respond: (res: IncomingMessage) => void,
  ) => void,
): HttpsRequestFn {
  return vi.fn((url, options, callback) => {
    const req = new MockClientRequest();
    const respond = (res: IncomingMessage) => {
      if (callback) {
        callback(res);
      }
    };
    process.nextTick(() => {
      if (!req.destroyed) {
        handler(url, options, req, respond);
      }
    });
    return req as unknown as ClientRequest;
  });
}

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}

function derInt(value: Buffer | number): Buffer {
  let b = Buffer.isBuffer(value) ? value : Buffer.from([value]);
  while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) {
    b = b.subarray(1);
  }
  if ((b[0] & 0x80) !== 0) {
    b = Buffer.concat([Buffer.from([0]), b]);
  }
  return derTag(0x02, b);
}

function derBitString(buf: Buffer): Buffer {
  return derTag(0x03, Buffer.from([0]), buf);
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    const enc = [v & 0x7f];
    while ((v >>= 7) > 0) {
      enc.unshift((v & 0x7f) | 0x80);
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

function formatUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yy = String(date.getUTCFullYear()).slice(-2);
  const value = `${yy}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return Buffer.from(value, 'ascii');
}

function makeSelfSignedCert(hostname: string): { key: string; cert: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const sigAlg = derTag(0x30, derOid('1.2.840.10045.4.3.2'));
  const subject = derTag(
    0x30,
    derTag(
      0x31,
      derTag(0x30, derOid('2.5.4.3'), derTag(0x0c, Buffer.from(hostname))),
    ),
  );
  const notBefore = new Date(Date.now() - 86_400_000);
  const notAfter = new Date(Date.now() + 86_400_000);
  const validity = derTag(
    0x30,
    derTag(0x17, formatUtcTime(notBefore)),
    derTag(0x17, formatUtcTime(notAfter)),
  );
  const sanExt = derTag(
    0x30,
    derOid('2.5.29.17'),
    derTag(0x04, derTag(0x30, derTag(0x82, Buffer.from(hostname)))),
  );
  const exts = derTag(0xa3, derTag(0x30, sanExt));
  const tbs = derTag(
    0x30,
    derTag(0xa0, derInt(2)),
    derInt(crypto.randomBytes(8)),
    sigAlg,
    subject,
    validity,
    subject,
    spki,
    exts,
  );
  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = derTag(0x30, tbs, sigAlg, derBitString(sig));
  const b64 = certDer.toString('base64').match(/.{1,64}/g) ?? [];
  const cert = `-----BEGIN CERTIFICATE-----\n${b64.join('\n')}\n-----END CERTIFICATE-----\n`;
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { key, cert };
}

describe('safe-fetch defaults', () => {
  it('aligns default byte cap with 100MB tool limit and separates connect/total timeouts', () => {
    expect(DEFAULT_MAX_BYTES).toBe(100 * 1024 * 1024);
    expect(DEFAULT_CONNECT_TIMEOUT_MS).toBe(10_000);
    expect(DEFAULT_TOTAL_TIMEOUT_MS).toBe(60_000);
    expect(DEFAULT_MAX_REDIRECTS).toBe(3);
  });
});

describe('isBlockedIp', () => {
  it.each([
    '0.0.0.0',
    '0.255.255.255',
    '10.0.0.1',
    '10.255.255.254',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '169.254.0.1',
    '172.16.0.1',
    '172.31.255.254',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.0.1',
    '192.168.255.254',
    '198.18.0.1',
    '198.19.255.254',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::127.0.0.1',
    '::93.184.216.34',
    '100::1',
    '64:ff9b::169.254.169.254',
    '64:ff9b::93.184.216.34',
    '64:ff9b:1::1',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    '2001:2::1',
    '2001:10::1',
    '2001:1ff::1',
    '2001:db8::1',
    '2002:7f00:0001::1',
    '2002:a9fe:a9fe::1',
    '2002:5db8:d822::1',
    '3fff::1',
    '3fff:0fff::1',
    '4000::1',
    '5f00::1',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe00::1',
    'fe80::1',
    'fe80::1%eth0',
    'febf::1',
    'fec0::1',
    'ff02::1',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:100.64.0.1',
    '::ffff:0:93.184.216.34',
    'not-an-ip',
  ])('blocks non-public address %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '93.184.216.34',
    '100.63.255.255',
    '100.128.0.1',
    '172.15.255.255',
    '172.32.0.1',
    '198.20.0.1',
    '2606:4700:4700::1111',
    '2606:2800:220:1:248:1893:25c8:1946',
    '2001:4860:4860::8888',
    '2001:200::1',
    '3fff:1000::1',
    '::ffff:93.184.216.34',
    '::ffff:5db8:d822',
  ])('allows public address %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });
});

describe('safeFetchChunks', () => {
  it('downloads a valid HTTPS CSV payload with agent disabled and Accept-Encoding: identity', async () => {
    const csv = 'email,first_name\nada@example.com,Ada\n';
    const lookup = makeLookup({
      'files.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    let capturedOptions: RequestOptions | undefined;
    let capturedUrl: URL | undefined;
    const requestFn = makeRequest((url, options, _req, respond) => {
      capturedUrl = url;
      capturedOptions = options;
      respond(
        makeMockResponse({
          statusCode: 200,
          headers: { 'content-type': 'text/csv' },
          body: csv,
        }) as unknown as IncomingMessage,
      );
    });

    const chunks = await safeFetchChunks(
      'https://files.example.com/contacts.csv',
      { lookup, request: requestFn },
    );

    expect(await decodeChunks(chunks)).toBe(csv);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith('files.example.com', {
      all: true,
      verbatim: true,
    });
    expect(capturedUrl?.toString()).toBe(
      'https://files.example.com/contacts.csv',
    );
    expect(capturedOptions?.agent).toBe(false);
    expect(capturedOptions?.headers).toEqual({ 'Accept-Encoding': 'identity' });
    expect(typeof capturedOptions?.lookup).toBe('function');
  });

  it('pins resolved records in socket lookup for both single and Happy Eyeballs all-mode without re-querying DNS', async () => {
    let calls = 0;
    const rebindingLookup: DnsLookupFn = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return [
          { address: '2606:4700:4700::1111', family: 6 },
          { address: '93.184.216.34', family: 4 },
        ];
      }
      return [{ address: '169.254.169.254', family: 4 }];
    });

    let allResult: unknown;
    let singleResult: unknown;
    let ipv4Result: unknown;

    const requestFn = makeRequest((_url, options, _req, respond) => {
      const pinned = options.lookup!;
      pinned('rebind.example.com', { all: true }, (_err, addresses) => {
        allResult = addresses;
        pinned('rebind.example.com', {}, (_err2, address, family) => {
          singleResult = { address, family };
          pinned(
            'rebind.example.com',
            { all: true, family: 4 },
            (_err3, v4Addresses) => {
              ipv4Result = v4Addresses;
              respond(
                makeMockResponse({
                  statusCode: 200,
                  body: 'email\npinned@example.com',
                }) as unknown as IncomingMessage,
              );
            },
          );
        });
      });
    });

    const chunks = await safeFetchChunks('https://rebind.example.com/c.csv', {
      lookup: rebindingLookup,
      request: requestFn,
    });

    expect(await decodeChunks(chunks)).toBe('email\npinned@example.com');
    expect(rebindingLookup).toHaveBeenCalledTimes(1);
    expect(allResult).toEqual([
      { address: '2606:4700:4700::1111', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ]);
    expect(singleResult).toEqual({
      address: '2606:4700:4700::1111',
      family: 6,
    });
    expect(ipv4Result).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('uses real node:https with pinned custom lookup, preserves TLS SNI, and never triggers a second DNS lookup', async () => {
    const { key, cert } = makeSelfSignedCert('files.example.com');
    let serverSni: string | boolean | undefined;
    let serverHost: string | undefined;
    let serverAcceptEncoding: string | undefined;

    const server = https.createServer({ key, cert }, (req, res) => {
      const tlsSocket = req.socket as TLSSocket;
      serverSni = tlsSocket.servername;
      serverHost = req.headers.host;
      serverAcceptEncoding = req.headers['accept-encoding'];
      res.writeHead(200, { 'content-type': 'text/csv' });
      res.end('email,first_name\nreal@example.com,Real\n');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = server.address() as AddressInfo;
      let dnsCalls = 0;
      const rebindingLookup: DnsLookupFn = vi.fn(async () => {
        dnsCalls++;
        if (dnsCalls === 1) {
          return [{ address: '93.184.216.34', family: 4 }];
        }
        return [{ address: '169.254.169.254', family: 4 }];
      });

      const observedPinnedRecords: Array<{
        hostname: string;
        records: LookupEntry[];
      }> = [];

      const loopbackBridgeRequest: HttpsRequestFn = (url, options, cb) => {
        const pinnedLookup = options.lookup!;
        return https.request(
          url,
          {
            ...options,
            ca: cert,
            lookup: (hostname, lookupOpts, lookupCb) => {
              pinnedLookup(hostname, lookupOpts, (err, address, family) => {
                if (err) {
                  lookupCb(err, '');
                  return;
                }
                const resolved = Array.isArray(address)
                  ? address.map((entry) => ({
                      address: entry.address,
                      family: entry.family,
                    }))
                  : [{ address, family: family ?? 4 }];
                observedPinnedRecords.push({ hostname, records: resolved });

                if (typeof lookupOpts === 'object' && lookupOpts?.all) {
                  lookupCb(null, [{ address: '127.0.0.1', family: 4 }]);
                } else {
                  lookupCb(null, '127.0.0.1', 4);
                }
              });
            },
          },
          cb,
        );
      };

      const chunks = await safeFetchChunks(
        `https://files.example.com:${port}/contacts.csv`,
        {
          lookup: rebindingLookup,
          request: loopbackBridgeRequest,
        },
      );

      const file = new File(chunks, 'contacts.csv', { type: 'text/csv' });
      expect(await file.text()).toBe(
        'email,first_name\nreal@example.com,Real\n',
      );
      expect(rebindingLookup).toHaveBeenCalledTimes(1);
      expect(observedPinnedRecords).toEqual([
        {
          hostname: 'files.example.com',
          records: [{ address: '93.184.216.34', family: 4 }],
        },
      ]);
      expect(serverSni).toBe('files.example.com');
      expect(serverHost).toBe(`files.example.com:${port}`);
      expect(serverAcceptEncoding).toBe('identity');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('sanitizes real TLS verification failures without leaking internal TLS error details', async () => {
    const { key, cert } = makeSelfSignedCert('files.example.com');
    const server = https.createServer({ key, cert }, (_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const { port } = server.address() as AddressInfo;
      const lookup = makeLookup({
        'files.example.com': [{ address: '93.184.216.34', family: 4 }],
      });
      const untrustedRequest: HttpsRequestFn = (url, options, cb) =>
        https.request(
          url,
          {
            ...options,
            lookup: (_hostname, lookupOpts, lookupCb) => {
              process.nextTick(() => {
                if (typeof lookupOpts === 'object' && lookupOpts?.all) {
                  lookupCb(null, [{ address: '127.0.0.1', family: 4 }]);
                } else {
                  lookupCb(null, '127.0.0.1', 4);
                }
              });
            },
          },
          cb,
        );

      await expect(
        safeFetchChunks(`https://files.example.com:${port}/contacts.csv`, {
          lookup,
          request: untrustedRequest,
        }),
      ).rejects.toThrow('Failed to fetch contact import URL: network error.');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('sanitizes raw socket errors like ECONNREFUSED without leaking internal port or error codes', async () => {
    const lookup = makeLookup({
      'files.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    const refusedRequest = makeRequest((_url, _options, req) => {
      const err: NodeJS.ErrnoException = new Error(
        'connect ECONNREFUSED 10.0.0.5:8080',
      );
      err.code = 'ECONNREFUSED';
      req.emit('error', err);
    });

    let thrown: Error | undefined;
    try {
      await safeFetchChunks('https://files.example.com/contacts.csv', {
        lookup,
        request: refusedRequest,
      });
    } catch (err) {
      thrown = err as Error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown?.message).toBe(
      'Failed to fetch contact import URL: network error.',
    );
    expect(thrown?.message).not.toContain('ECONNREFUSED');
    expect(thrown?.message).not.toContain('10.0.0.5');
  });

  it('sanitizes mid-stream errors and truncated responses', async () => {
    const lookup = makeLookup({
      'files.example.com': [{ address: '93.184.216.34', family: 4 }],
    });

    const resetRequest = makeRequest((_url, _options, _req, respond) => {
      const stream = new PassThrough();
      const res = makeMockResponse({ statusCode: 200, stream });
      respond(res as unknown as IncomingMessage);
      process.nextTick(() => {
        stream.write('email\n');
        stream.destroy(new Error('read ECONNRESET'));
      });
    });

    await expect(
      safeFetchChunks('https://files.example.com/reset.csv', {
        lookup,
        request: resetRequest,
      }),
    ).rejects.toThrow('Failed to fetch contact import URL: network error.');

    const midStreamResetRequest = makeRequest(
      (_url, _options, _req, respond) => {
        const stream = new PassThrough();
        const res = makeMockResponse({ statusCode: 200, stream });
        respond(res as unknown as IncomingMessage);
        setTimeout(() => {
          stream.write('email\n');
          stream.destroy(new Error('read ECONNRESET'));
        }, 10);
      },
    );

    await expect(
      safeFetchChunks('https://files.example.com/mid-reset.csv', {
        lookup,
        request: midStreamResetRequest,
      }),
    ).rejects.toThrow('Failed to fetch contact import URL: network error.');

    const truncatedRequest = makeRequest((_url, _options, _req, respond) => {
      const stream = new PassThrough();
      const res = makeMockResponse({
        statusCode: 200,
        stream,
        complete: false,
      });
      respond(res as unknown as IncomingMessage);
      process.nextTick(() => {
        stream.write('email\n');
        stream.end();
      });
    });

    await expect(
      safeFetchChunks('https://files.example.com/truncated.csv', {
        lookup,
        request: truncatedRequest,
      }),
    ).rejects.toThrow('Failed to fetch contact import URL: network error.');
  });

  it('allows public IPv6 destinations', async () => {
    const lookup = makeLookup({
      'ipv6.example.com': [{ address: '2606:4700:4700::1111', family: 6 }],
    });
    const requestFn = makeRequest((_url, _options, _req, respond) => {
      respond(
        makeMockResponse({
          statusCode: 200,
          body: 'email\na@b.com',
        }) as unknown as IncomingMessage,
      );
    });

    const chunks = await safeFetchChunks('https://ipv6.example.com/c.csv', {
      lookup,
      request: requestFn,
    });
    expect(await decodeChunks(chunks)).toBe('email\na@b.com');
  });

  it('allows bare public IPv4 literals without invoking DNS lookup', async () => {
    const lookup = vi.fn();
    const requestFn = makeRequest((_url, options, _req, respond) => {
      options.lookup!('93.184.216.34', { all: true }, (err, records) => {
        expect(err).toBeNull();
        expect(records).toEqual([{ address: '93.184.216.34', family: 4 }]);
        respond(
          makeMockResponse({
            statusCode: 200,
            body: 'email\nip@example.com',
          }) as unknown as IncomingMessage,
        );
      });
    });

    const chunks = await safeFetchChunks('https://93.184.216.34/c.csv', {
      lookup,
      request: requestFn,
    });
    expect(await decodeChunks(chunks)).toBe('email\nip@example.com');
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    'http://files.example.com/contacts.csv',
    'file:///etc/passwd',
    'data:text/csv,email%0Aa@b.com',
    'ftp://files.example.com/contacts.csv',
  ])('rejects non-HTTPS scheme %s', async (url) => {
    const requestFn = vi.fn();
    await expect(safeFetchChunks(url, { request: requestFn })).rejects.toThrow(
      'Only HTTPS URLs are allowed',
    );
    expect(requestFn).not.toHaveBeenCalled();
  });

  it('rejects URLs with embedded credentials', async () => {
    const requestFn = vi.fn();
    await expect(
      safeFetchChunks('https://user:pass@files.example.com/c.csv', {
        request: requestFn,
      }),
    ).rejects.toThrow('embedded credentials');
    expect(requestFn).not.toHaveBeenCalled();
  });

  it('rejects invalid URL syntax', async () => {
    const requestFn = vi.fn();
    await expect(
      safeFetchChunks('not a url', { request: requestFn }),
    ).rejects.toThrow('Invalid URL');
    expect(requestFn).not.toHaveBeenCalled();
  });

  it.each([
    'https://example.com./contacts.csv',
    'https://localhost./',
    'https://app.localhost./contacts.csv',
  ])('rejects trailing-dot hostname %s before DNS or network access', async (url) => {
    const lookup = vi.fn();
    const requestFn = vi.fn();
    await expect(
      safeFetchChunks(url, { lookup, request: requestFn }),
    ).rejects.toThrow('trailing dots');
    expect(lookup).not.toHaveBeenCalled();
    expect(requestFn).not.toHaveBeenCalled();
  });

  it.each([
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/internal.csv',
    'https://172.16.0.1/internal.csv',
    'https://192.168.1.1/internal.csv',
    'https://100.64.0.1/cgnat.csv',
    'https://127.0.0.1/loopback.csv',
    'https://0.0.0.0/zero.csv',
    'https://2852039166/latest/meta-data/',
    'https://0xa9fea9fe/latest/meta-data/',
    'https://[::1]/loopback.csv',
    'https://[fc00::1]/ula.csv',
    'https://[fe80::1]/link-local.csv',
    'https://[::ffff:169.254.169.254]/imds.csv',
    'https://[::ffff:a9fe:a9fe]/imds.csv',
    'https://[::ffff:7f00:1]/loopback.csv',
    'https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/teredo.csv',
    'https://[2001:2::1]/bench.csv',
    'https://[2002:7f00:0001::1]/6to4.csv',
    'https://[3fff::1]/doc.csv',
    'https://[5f00::1]/srv6.csv',
    'https://[4000::1]/unallocated.csv',
    'https://[64:ff9b::169.254.169.254]/nat64.csv',
  ])('blocks bare private/internal IP literal %s', async (url) => {
    const lookup = vi.fn();
    const requestFn = vi.fn();
    await expect(
      safeFetchChunks(url, { lookup, request: requestFn }),
    ).rejects.toThrow('non-public IP address');
    expect(lookup).not.toHaveBeenCalled();
    expect(requestFn).not.toHaveBeenCalled();
  });

  it('blocks localhost hostnames without making a request', async () => {
    const lookup = vi.fn();
    const requestFn = vi.fn();
    await expect(
      safeFetchChunks('https://localhost/contacts.csv', {
        lookup,
        request: requestFn,
      }),
    ).rejects.toThrow('non-public host');
    await expect(
      safeFetchChunks('https://app.localhost/contacts.csv', {
        lookup,
        request: requestFn,
      }),
    ).rejects.toThrow('non-public host');
    expect(lookup).not.toHaveBeenCalled();
    expect(requestFn).not.toHaveBeenCalled();
  });

  it('blocks GCP metadata hostname resolving to 169.254.169.254', async () => {
    const lookup = makeLookup({
      'metadata.google.internal': [{ address: '169.254.169.254', family: 4 }],
    });
    const requestFn = vi.fn();

    await expect(
      safeFetchChunks('https://metadata.google.internal/computeMetadata/v1/', {
        lookup,
        request: requestFn,
      }),
    ).rejects.toThrow('non-public IP address');
    expect(requestFn).not.toHaveBeenCalled();
  });

  it.each([
    ['10.1.2.3', 4],
    ['172.16.5.4', 4],
    ['192.168.10.20', 4],
    ['100.64.12.34', 4],
    ['127.0.0.1', 4],
    ['::1', 6],
    ['fc00::1', 6],
    ['fe80::1', 6],
    ['fe00::1', 6],
    ['::ffff:169.254.169.254', 6],
    ['::ffff:7f00:1', 6],
    ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 6],
    ['2001:2::1', 6],
    ['2002:7f00:0001::1', 6],
    ['3fff::1', 6],
    ['5f00::1', 6],
    ['4000::1', 6],
    ['64:ff9b::169.254.169.254', 6],
  ] as const)('blocks hostnames resolving to non-public address %s', async (address, family) => {
    const lookup = makeLookup({
      'rebind.example.com': [{ address, family }],
    });
    const requestFn = vi.fn();

    await expect(
      safeFetchChunks('https://rebind.example.com/c.csv', {
        lookup,
        request: requestFn,
      }),
    ).rejects.toThrow('non-public IP address');
    expect(requestFn).not.toHaveBeenCalled();
  });

  it('blocks dual-homed hostnames when any resolved record is private', async () => {
    const lookup = makeLookup({
      'dual.example.com': [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ],
    });
    const requestFn = vi.fn();

    await expect(
      safeFetchChunks('https://dual.example.com/c.csv', {
        lookup,
        request: requestFn,
      }),
    ).rejects.toThrow('non-public IP address');
    expect(requestFn).not.toHaveBeenCalled();
  });

  it('fails closed when DNS returns no records or errors', async () => {
    const emptyLookup = makeLookup({ 'empty.example.com': [] });
    const requestFn = vi.fn();

    await expect(
      safeFetchChunks('https://empty.example.com/c.csv', {
        lookup: emptyLookup,
        request: requestFn,
      }),
    ).rejects.toThrow('Unable to resolve hostname');
    await expect(
      safeFetchChunks('https://missing.example.com/c.csv', {
        lookup: emptyLookup,
        request: requestFn,
      }),
    ).rejects.toThrow('Unable to resolve hostname');
    expect(requestFn).not.toHaveBeenCalled();
  });

  it('aborts slow DNS lookups strictly at connectTimeoutMs', async () => {
    let rejectLateDns: ((err: Error) => void) | undefined;
    const slowLookup: DnsLookupFn = vi.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectLateDns = reject;
        }),
    );
    const requestFn = vi.fn();

    const started = Date.now();
    await expect(
      safeFetchChunks('https://tarpit-dns.example.com/c.csv', {
        lookup: slowLookup,
        request: requestFn,
        connectTimeoutMs: 40,
        totalTimeoutMs: 5_000,
      }),
    ).rejects.toThrow('timed out after 40ms');
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(1_000);
    expect(requestFn).not.toHaveBeenCalled();

    rejectLateDns?.(new Error('ETIMEDOUT'));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it('blocks 302 redirect from public host to private HTTP IMDS and destroys redirect stream', async () => {
    const lookup = makeLookup({
      'public.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    const redirectStream = new PassThrough();
    const requestFn = makeRequest((_url, _options, _req, respond) => {
      respond(
        makeMockResponse({
          statusCode: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          stream: redirectStream,
        }) as unknown as IncomingMessage,
      );
    });

    await expect(
      safeFetchChunks('https://public.example.com/start', {
        lookup,
        request: requestFn,
      }),
    ).rejects.toThrow('Only HTTPS URLs are allowed');
    expect(requestFn).toHaveBeenCalledTimes(1);
    expect(redirectStream.destroyed).toBe(true);
  });

  it('blocks 302 redirect from public host to private HTTPS IP or internal DNS', async () => {
    const lookup = makeLookup({
      'public.example.com': [{ address: '93.184.216.34', family: 4 }],
      'internal.example.com': [{ address: '192.168.1.50', family: 4 }],
    });

    const redirectToIp = makeRequest((_url, _options, _req, respond) => {
      respond(
        makeMockResponse({
          statusCode: 302,
          headers: { location: 'https://169.254.169.254/latest/meta-data/' },
          body: null,
        }) as unknown as IncomingMessage,
      );
    });
    await expect(
      safeFetchChunks('https://public.example.com/start', {
        lookup,
        request: redirectToIp,
      }),
    ).rejects.toThrow('non-public IP address');
    expect(redirectToIp).toHaveBeenCalledTimes(1);

    const redirectToDns = makeRequest((_url, _options, _req, respond) => {
      respond(
        makeMockResponse({
          statusCode: 302,
          headers: { location: 'https://internal.example.com/secret.csv' },
          body: null,
        }) as unknown as IncomingMessage,
      );
    });
    await expect(
      safeFetchChunks('https://public.example.com/start', {
        lookup,
        request: redirectToDns,
      }),
    ).rejects.toThrow('non-public IP address');
    expect(redirectToDns).toHaveBeenCalledTimes(1);
  });

  it('follows up to 3 valid HTTPS redirects and rejects more than 3', async () => {
    const lookup = makeLookup({
      'public.example.com': [{ address: '93.184.216.34', family: 4 }],
    });

    let hop = 0;
    const threeHops = makeRequest((_url, _options, _req, respond) => {
      hop++;
      if (hop <= 3) {
        respond(
          makeMockResponse({
            statusCode: 302,
            headers: { location: `/step-${hop}` },
            body: null,
          }) as unknown as IncomingMessage,
        );
        return;
      }
      respond(
        makeMockResponse({
          statusCode: 200,
          body: 'email\nok@example.com',
        }) as unknown as IncomingMessage,
      );
    });

    const ok = await safeFetchChunks('https://public.example.com/step-0', {
      lookup,
      request: threeHops,
    });
    expect(await decodeChunks(ok)).toBe('email\nok@example.com');
    expect(threeHops).toHaveBeenCalledTimes(4);

    const endlessRedirects = makeRequest((_url, _options, _req, respond) => {
      respond(
        makeMockResponse({
          statusCode: 302,
          headers: { location: 'https://public.example.com/loop' },
          body: null,
        }) as unknown as IncomingMessage,
      );
    });
    await expect(
      safeFetchChunks('https://public.example.com/loop', {
        lookup,
        request: endlessRedirects,
      }),
    ).rejects.toThrow('Too many redirects');
    expect(endlessRedirects).toHaveBeenCalledTimes(4);
  });

  it('rejects oversized responses via Content-Length before reading body and destroys stream', async () => {
    const lookup = makeLookup({
      'public.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    const stream = new PassThrough();
    let dataListenerAttached = false;
    stream.on('newListener', (event) => {
      if (event === 'data') {
        dataListenerAttached = true;
      }
    });
    let capturedReq: MockClientRequest | undefined;
    const requestFn = makeRequest((_url, _options, req, respond) => {
      capturedReq = req;
      respond(
        makeMockResponse({
          statusCode: 200,
          headers: { 'content-length': '1024' },
          stream,
        }) as unknown as IncomingMessage,
      );
    });

    await expect(
      safeFetchChunks('https://public.example.com/huge.csv', {
        lookup,
        request: requestFn,
        maxBytes: 512,
      }),
    ).rejects.toThrow('exceeds maximum allowed size');
    expect(dataListenerAttached).toBe(false);
    expect(stream.destroyed).toBe(true);
    expect(capturedReq?.destroyed).toBe(true);
  });

  it('aborts streaming chunked responses without Content-Length immediately when maxBytes is exceeded and destroys stream', async () => {
    const lookup = makeLookup({
      'public.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    const stream = new PassThrough();
    let capturedReq: MockClientRequest | undefined;
    const requestFn = makeRequest((_url, _options, req, respond) => {
      capturedReq = req;
      respond(
        makeMockResponse({
          statusCode: 200,
          stream,
        }) as unknown as IncomingMessage,
      );
      process.nextTick(() => {
        stream.write(Buffer.alloc(64, 65));
        stream.write(Buffer.alloc(64, 65));
        if (!stream.destroyed) {
          stream.write(Buffer.alloc(64, 65));
        }
      });
    });

    await expect(
      safeFetchChunks('https://public.example.com/stream.csv', {
        lookup,
        request: requestFn,
        maxBytes: 128,
      }),
    ).rejects.toThrow('exceeds maximum allowed size');
    expect(stream.destroyed).toBe(true);
    expect(capturedReq?.destroyed).toBe(true);
  });

  it('still enforces maxBytes when Content-Length under-reports actual body size', async () => {
    const lookup = makeLookup({
      'public.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    const stream = new PassThrough();
    const requestFn = makeRequest((_url, _options, _req, respond) => {
      respond(
        makeMockResponse({
          statusCode: 200,
          headers: { 'content-length': '10' },
          stream,
        }) as unknown as IncomingMessage,
      );
      process.nextTick(() => {
        stream.end(Buffer.alloc(256, 65));
      });
    });

    await expect(
      safeFetchChunks('https://public.example.com/spoofed.csv', {
        lookup,
        request: requestFn,
        maxBytes: 128,
      }),
    ).rejects.toThrow('exceeds maximum allowed size');
    expect(stream.destroyed).toBe(true);
  });

  it('blocks protocol-relative redirects to private IPs and redirects missing Location', async () => {
    const lookup = makeLookup({
      'public.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    const protoRelative = makeRequest((_url, _options, _req, respond) => {
      respond(
        makeMockResponse({
          statusCode: 302,
          headers: { location: '//169.254.169.254/latest/meta-data/' },
          body: null,
        }) as unknown as IncomingMessage,
      );
    });
    await expect(
      safeFetchChunks('https://public.example.com/start', {
        lookup,
        request: protoRelative,
      }),
    ).rejects.toThrow('non-public IP address');
    expect(protoRelative).toHaveBeenCalledTimes(1);

    const missingLocation = makeRequest((_url, _options, _req, respond) => {
      respond(
        makeMockResponse({
          statusCode: 302,
          body: null,
        }) as unknown as IncomingMessage,
      );
    });
    await expect(
      safeFetchChunks('https://public.example.com/start', {
        lookup,
        request: missingLocation,
      }),
    ).rejects.toThrow('missing Location');
  });

  it('aborts hanging response headers at connectTimeoutMs', async () => {
    const lookup = makeLookup({
      'slow.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    let capturedReq: MockClientRequest | undefined;
    const slowRequest = makeRequest((_url, _options, req) => {
      capturedReq = req;
    });

    await expect(
      safeFetchChunks('https://slow.example.com/hang.csv', {
        lookup,
        request: slowRequest,
        connectTimeoutMs: 30,
        totalTimeoutMs: 5_000,
      }),
    ).rejects.toThrow('timed out after 30ms');
    expect(capturedReq?.destroyed).toBe(true);
  });

  it('aborts stalled streaming responses at totalTimeoutMs and destroys stream', async () => {
    const lookup = makeLookup({
      'stalled.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    const stream = new PassThrough();
    let capturedReq: MockClientRequest | undefined;
    const requestFn = makeRequest((_url, _options, req, respond) => {
      capturedReq = req;
      respond(
        makeMockResponse({
          statusCode: 200,
          stream,
        }) as unknown as IncomingMessage,
      );
      process.nextTick(() => {
        stream.write('email\n');
      });
    });

    await expect(
      safeFetchChunks('https://stalled.example.com/slow.csv', {
        lookup,
        request: requestFn,
        connectTimeoutMs: 5_000,
        totalTimeoutMs: 40,
      }),
    ).rejects.toThrow('timed out after 40ms');
    expect(stream.destroyed).toBe(true);
    expect(capturedReq?.destroyed).toBe(true);
  });

  it('throws an actionable error on non-OK HTTP responses and destroys stream', async () => {
    const lookup = makeLookup({
      'public.example.com': [{ address: '93.184.216.34', family: 4 }],
    });
    const stream = new PassThrough();
    const requestFn = makeRequest((_url, _options, _req, respond) => {
      respond(
        makeMockResponse({
          statusCode: 404,
          statusMessage: 'Not Found',
          stream,
        }) as unknown as IncomingMessage,
      );
    });

    await expect(
      safeFetchChunks('https://public.example.com/missing.csv', {
        lookup,
        request: requestFn,
      }),
    ).rejects.toThrow('Failed to fetch URL (404 Not Found)');
    expect(stream.destroyed).toBe(true);
  });
});
