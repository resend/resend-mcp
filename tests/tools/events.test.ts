import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addEventTools } from '../../src/tools/events.js';

const send = vi.fn();

const resend = {
  events: { send },
} as unknown as Resend;

async function makeClient() {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  addEventTools(server, resend);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

describe('send-event', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    send.mockResolvedValue({
      data: { object: 'event', event: 'order.created' },
      error: null,
    });
  });

  it('passes idempotencyKey as the SDK options argument', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'send-event',
      arguments: {
        event: 'order.created',
        email: 'ana@example.com',
        idempotencyKey: 'order/123',
      },
    });

    expect(result.isError).toBeFalsy();
    expect(send).toHaveBeenCalledWith(
      { event: 'order.created', email: 'ana@example.com' },
      { idempotencyKey: 'order/123' },
    );
  });
});
