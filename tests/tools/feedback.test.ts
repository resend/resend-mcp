import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addFeedbackTools } from '../../src/tools/feedback.js';

const post = vi.fn();

const resend = { post } as unknown as Resend;

async function makeClient() {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  addFeedbackTools(server, resend);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

function textOf(result: { content: Array<{ type: string; text?: string }> }) {
  return result.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
}

describe('submit-feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('posts the message with the mcp source', async () => {
    post.mockResolvedValue({
      data: { object: 'feedback', id: 'fb_123' },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'submit-feedback',
      arguments: { message: 'list-contacts ignores the segment filter' },
    });

    expect(post).toHaveBeenCalledWith('/feedback', {
      message: 'list-contacts ignores the segment filter',
      source: 'mcp',
    });
    expect(textOf(result as never)).toContain('fb_123');
  });

  it('passes metadata through', async () => {
    post.mockResolvedValue({
      data: { object: 'feedback', id: 'fb_123' },
      error: null,
    });
    const client = await makeClient();

    await client.callTool({
      name: 'submit-feedback',
      arguments: {
        message: 'create-broadcast rejected a valid segment',
        metadata: { tool: 'create-broadcast' },
      },
    });

    expect(post).toHaveBeenCalledWith('/feedback', {
      message: 'create-broadcast rejected a valid segment',
      source: 'mcp',
      metadata: { tool: 'create-broadcast' },
    });
  });

  it('rejects an empty message without calling the API', async () => {
    const client = await makeClient();

    const result = await client.callTool({
      name: 'submit-feedback',
      arguments: { message: '' },
    });

    expect(result.isError).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });

  it('rejects metadata over 8,192 JSON bytes without calling the API', async () => {
    const client = await makeClient();

    const result = await client.callTool({
      name: 'submit-feedback',
      arguments: { message: 'Hi', metadata: { note: 'é'.repeat(4_100) } },
    });

    expect(result.isError).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });

  it('reports API errors', async () => {
    post.mockResolvedValue({
      data: null,
      error: { name: 'validation_error', message: 'Invalid metadata' },
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'submit-feedback',
      arguments: { message: 'Hi' },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result as never)).toContain('Invalid metadata');
  });
});
