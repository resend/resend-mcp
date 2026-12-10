import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addContactTools } from '../../src/tools/contacts.js';

const add = vi.fn();
const remove = vi.fn();

const resend = {
  contacts: { segments: { add, remove } },
} as unknown as Resend;

async function makeClient() {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  addContactTools(server, resend);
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

describe('add-contact-to-segment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('adds a contact by ID and returns the contact ID', async () => {
    add.mockResolvedValue({ data: { id: 'contact_1' }, error: null });

    const client = await makeClient();
    const result = await client.callTool({
      name: 'add-contact-to-segment',
      arguments: { contactId: 'contact_1', segmentId: 'seg_1' },
    });

    expect(add).toHaveBeenCalledWith({
      contactId: 'contact_1',
      segmentId: 'seg_1',
    });
    const text = textOf(result as never);
    expect(text).toContain('Contact added to segment successfully.');
    expect(text).toContain('Contact ID: contact_1');
    expect(text).not.toContain('Segment ID:');
  });

  it('adds a contact by email and returns the contact ID', async () => {
    add.mockResolvedValue({ data: { id: 'contact_1' }, error: null });

    const client = await makeClient();
    const result = await client.callTool({
      name: 'add-contact-to-segment',
      arguments: { email: 'delivered@resend.dev', segmentId: 'seg_1' },
    });

    expect(add).toHaveBeenCalledWith({
      email: 'delivered@resend.dev',
      segmentId: 'seg_1',
    });
    expect(textOf(result as never)).toContain('Contact ID: contact_1');
  });
});

describe('remove-contact-from-segment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('removes a contact and returns the contact ID', async () => {
    remove.mockResolvedValue({
      data: { id: 'contact_1', audienceId: 'seg_1', deleted: true },
      error: null,
    });

    const client = await makeClient();
    const result = await client.callTool({
      name: 'remove-contact-from-segment',
      arguments: { email: 'delivered@resend.dev', segmentId: 'seg_1' },
    });

    const text = textOf(result as never);
    expect(text).toContain('Contact removed from segment successfully.');
    expect(text).toContain('Contact ID: contact_1');
    expect(text).not.toContain('Segment ID:');
  });
});
