import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addTopicTools } from '../../src/tools/topics.js';

const create = vi.fn();
const update = vi.fn();

const resend = {
  topics: { create, update },
} as unknown as Resend;

async function makeClient() {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  addTopicTools(server, resend);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('create-topic', () => {
  beforeEach(() => {
    create.mockResolvedValue({ data: { id: 'topic_1' }, error: null });
  });

  it.each(['public', 'private'])('creates a %s topic', async (visibility) => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'create-topic',
      arguments: {
        name: 'Product updates',
        defaultSubscription: 'opt_in',
        visibility,
      },
    });

    expect(result.isError).toBeFalsy();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ visibility }),
    );
  });

  it('leaves visibility unset when omitted', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'create-topic',
      arguments: { name: 'Product updates', defaultSubscription: 'opt_in' },
    });

    expect(result.isError).toBeFalsy();
    expect(create.mock.calls[0][0].visibility).toBeUndefined();
  });

  it('rejects an unknown visibility', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'create-topic',
      arguments: {
        name: 'Product updates',
        defaultSubscription: 'opt_in',
        visibility: 'hidden',
      },
    });

    expect(result.isError).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('update-topic', () => {
  beforeEach(() => {
    update.mockResolvedValue({ data: { id: 'topic_1' }, error: null });
  });

  it.each([
    'public',
    'private',
  ])('changes only the visibility to %s', async (visibility) => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'update-topic',
      arguments: { id: 'topic_1', visibility },
    });

    expect(result.isError).toBeFalsy();
    expect(update).toHaveBeenCalledWith({ id: 'topic_1', visibility });
  });

  it('leaves visibility unset when omitted', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'update-topic',
      arguments: { id: 'topic_1', name: 'Renamed' },
    });

    expect(result.isError).toBeFalsy();
    expect(update).toHaveBeenCalledWith({ id: 'topic_1', name: 'Renamed' });
  });

  it('rejects an unknown visibility', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'update-topic',
      arguments: { id: 'topic_1', visibility: 'hidden' },
    });

    expect(result.isError).toBe(true);
    expect(update).not.toHaveBeenCalled();
  });
});
