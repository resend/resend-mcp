import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  REQUEST_TIMEOUT_MS,
  TimeoutResend,
} from '../../src/lib/resend-client.js';

function stalledFetch() {
  return vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason),
        );
      }),
  );
}

function stalledBodyFetch() {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data": ['));
        init?.signal?.addEventListener('abort', () =>
          controller.error(init.signal?.reason),
        );
      },
    });
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TimeoutResend', () => {
  it('defaults to a 30 s request timeout', () => {
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it('returns an error when the API never answers', async () => {
    vi.stubGlobal('fetch', stalledFetch());
    const resend = new TimeoutResend('re_test', { timeoutMs: 50 });

    const result = await resend.emails.list();

    expect(result.data).toBeNull();
    expect(result.error).not.toBeNull();
  });

  it('returns an error when the response body stalls', async () => {
    vi.stubGlobal('fetch', stalledBodyFetch());
    const resend = new TimeoutResend('re_test', { timeoutMs: 50 });

    const result = await resend.emails.list();

    expect(result.data).toBeNull();
    expect(result.error).not.toBeNull();
  });

  it('says a timed-out read can be retried safely', async () => {
    vi.stubGlobal('fetch', stalledFetch());
    const resend = new TimeoutResend('re_test', { timeoutMs: 50 });

    const result = await resend.emails.list();

    expect(result.error?.message).toContain('did not respond');
    expect(result.error?.message).not.toContain(
      'may still have been processed',
    );
  });

  it('warns that a timed-out send may have gone through', async () => {
    vi.stubGlobal('fetch', stalledFetch());
    const resend = new TimeoutResend('re_test', { timeoutMs: 50 });

    const result = await resend.emails.send({
      from: 'a@example.com',
      to: 'b@example.com',
      subject: 'hi',
      text: 'hi',
    });

    expect(result.data).toBeNull();
    expect(result.error?.message).toContain('may still have been processed');
  });

  it('still answers when the API responds in time', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ object: 'list', data: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    const resend = new TimeoutResend('re_test', { timeoutMs: 50 });

    const result = await resend.emails.list();

    expect(result.error).toBeNull();
    expect(result.data).toEqual({ object: 'list', data: [] });
  });
});
