import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { describe, expect, it } from 'vitest';
import { createMcpServer } from '../src/server.js';

describe('createMcpServer', () => {
  it('returns an MCP server with connect method', () => {
    const resend = {} as Resend;
    const server = createMcpServer(resend, {
      senderEmailAddress: 'from@test.dev',
      replierEmailAddresses: ['reply@test.dev'],
    });
    expect(server).toBeDefined();
    expect(typeof server.connect).toBe('function');
  });

  it('points every other tool to submit-feedback', async () => {
    const server = createMcpServer({} as Resend, {}, 're_test');
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const { tools } = await client.listTools();
    const others = tools.filter((tool) => tool.name !== 'submit-feedback');

    expect(tools.map((tool) => tool.name)).toContain('submit-feedback');
    expect(others.length).toBeGreaterThan(0);
    for (const tool of others) {
      expect(tool.description, tool.name).toMatch(
        /report it with submit-feedback\.$/,
      );
    }
  });

  it('accepts empty sender and repliers', () => {
    const resend = {} as Resend;
    const server = createMcpServer(resend, {
      replierEmailAddresses: [],
    });
    expect(server).toBeDefined();
    expect(typeof server.connect).toBe('function');
  });
});
