import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResendEditorClient } from '../../src/lib/resend-editor-client.js';
import { addTemplateTools } from '../../src/tools/templates.js';

const create = vi.fn();
const update = vi.fn();

const resend = {
  templates: { create, update },
} as unknown as Resend;

async function makeClient() {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  addTemplateTools(server, resend, {} as ResendEditorClient, {
    withEditorSession: async (_connection, fn) => fn(),
  });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

describe('template empty string fields', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue({
      data: { id: 'tmpl_1' },
      error: null,
    });
    update.mockResolvedValue({
      data: { id: 'tmpl_1' },
      error: null,
    });
  });

  it('passes empty text through create-template', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'create-template',
      arguments: {
        name: 'Welcome',
        html: '<p>Hello</p>',
        text: '',
      },
    });

    expect(result.isError).toBeFalsy();
    expect(create).toHaveBeenCalledWith({
      name: 'Welcome',
      html: '<p>Hello</p>',
      text: '',
    });
  });

  it('passes empty text through update-template', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'update-template',
      arguments: {
        id: 'tmpl_1',
        text: '',
      },
    });

    expect(result.isError).toBeFalsy();
    expect(update).toHaveBeenCalledWith('tmpl_1', { text: '' });
  });

  it('passes empty subject through update-template', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'update-template',
      arguments: { id: 'tmpl_1', subject: '' },
    });

    expect(result.isError).toBeFalsy();
    expect(update).toHaveBeenCalledWith('tmpl_1', { subject: '' });
  });
});

describe('template name length', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue({
      data: { id: 'tmpl_1' },
      error: null,
    });
    update.mockResolvedValue({
      data: { id: 'tmpl_1' },
      error: null,
    });
  });

  it('advertises maxLength 50 for name', async () => {
    const client = await makeClient();
    const { tools } = await client.listTools();

    for (const toolName of [
      'create-template',
      'update-template',
      'compose-template',
    ]) {
      const tool = tools.find((t) => t.name === toolName);
      expect(tool?.inputSchema.properties?.name).toMatchObject({
        maxLength: 50,
      });
    }
  });

  it('rejects a create-template name longer than 50 characters', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'create-template',
      arguments: {
        name: 'a'.repeat(51),
        html: '<p>Hello</p>',
      },
    });

    expect(result.isError).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  it('accepts a create-template name of exactly 50 characters', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'create-template',
      arguments: {
        name: 'a'.repeat(50),
        html: '<p>Hello</p>',
      },
    });

    expect(result.isError).toBeFalsy();
    expect(create).toHaveBeenCalledWith({
      name: 'a'.repeat(50),
      html: '<p>Hello</p>',
    });
  });

  it('rejects an update-template name longer than 50 characters', async () => {
    const client = await makeClient();
    const result = await client.callTool({
      name: 'update-template',
      arguments: {
        id: 'tmpl_1',
        name: 'a'.repeat(51),
      },
    });

    expect(result.isError).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('publish-template guidance', () => {
  it('explains the 422 when a publish would break a live automation', async () => {
    const client = await makeClient();
    const { tools } = await client.listTools();
    const description =
      tools.find((t) => t.name === 'publish-template')?.description ?? '';

    expect(description).toContain(
      'a publish that would break one is rejected: the API returns a 422 whose message counts the broken automations and names up to five of them (name and id)',
    );
    expect(description).toContain('The template stays on its current version.');
    expect(description).toContain(
      'needs the automation stopped first with stop-automation. While it drains (drain: true), its runs in progress still send the published template, so the publish stays blocked until they finish. Stopping with drain: false cancels them and clears the block right away. Ask the user before stopping it, and which of the two they want.',
    );
  });
});
