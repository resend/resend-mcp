import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addAutomationTools } from '../../src/tools/automations.js';

const create = vi.fn();
const get = vi.fn();
const duplicate = vi.fn();
const cancel = vi.fn();
const retry = vi.fn();
const listRuns = vi.fn();
const getRun = vi.fn();
const post = vi.fn();

const resend = {
  post,
  automations: {
    create,
    get,
    duplicate,
    runs: { cancel, retry, list: listRuns, get: getRun },
  },
} as unknown as Resend;

const workflow = {
  steps: [
    {
      key: 'trigger',
      type: 'trigger',
      config: { eventName: 'user.created' },
      next: null,
    },
  ],
};

async function makeClient() {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  addAutomationTools(server, resend);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

describe('automation preview URLs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('links to the editor route on create-automation', async () => {
    create.mockResolvedValue({ data: { id: 'aut_1' }, error: null });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'create-automation',
      arguments: { name: 'Welcome Series', workflow },
    });

    expect(result.isError).toBeFalsy();
    const text = (result.content as Array<{ type: string; text: string }>)
      .map((c) => c.text)
      .join('\n');
    expect(text).toContain(
      'Preview: https://resend.com/automations/aut_1/editor',
    );
  });

  it('links to the editor route on get-automation', async () => {
    get.mockResolvedValue({
      data: {
        id: 'aut_1',
        name: 'Welcome Series',
        status: 'enabled',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: null,
        steps: [],
        connections: [],
      },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'get-automation',
      arguments: { id: 'aut_1' },
    });

    expect(result.isError).toBeFalsy();
    const text = (result.content as Array<{ type: string; text: string }>)
      .map((c) => c.text)
      .join('\n');
    expect(text).toContain(
      'Preview: https://resend.com/automations/aut_1/editor',
    );
  });

  it('links to the editor route on duplicate-automation', async () => {
    duplicate.mockResolvedValue({ data: { id: 'aut_2' }, error: null });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'duplicate-automation',
      arguments: { id: 'aut_1' },
    });

    expect(result.isError).toBeFalsy();
    const text = (result.content as Array<{ type: string; text: string }>)
      .map((c) => c.text)
      .join('\n');
    expect(text).toContain(
      'Preview: https://resend.com/automations/aut_2/editor',
    );
  });
});

describe('stop-automation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('cancels runs in progress when drain is omitted', async () => {
    post.mockResolvedValue({
      data: { object: 'automation', id: 'aut_1', status: 'disabled' },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'stop-automation',
      arguments: { id: 'https://resend.com/automations/aut_1' },
    });

    expect(result.isError).toBeFalsy();
    expect(post).toHaveBeenCalledWith('/automations/aut_1/stop', {
      drain: false,
    });
    expect(JSON.stringify(result.content)).toContain('were cancelled');
  });

  it('lets runs in progress finish when drain is true', async () => {
    post.mockResolvedValue({
      data: { object: 'automation', id: 'aut_1', status: 'draining' },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'stop-automation',
      arguments: { id: 'aut_1', drain: true },
    });

    expect(result.isError).toBeFalsy();
    expect(post).toHaveBeenCalledWith('/automations/aut_1/stop', {
      drain: true,
    });
    expect(JSON.stringify(result.content)).toContain('Status: draining');
  });
});

describe('cancel-automation-run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('cancels the run of the automation a dashboard URL points to', async () => {
    cancel.mockResolvedValue({
      data: { object: 'automation_run', id: 'run_1', status: 'cancelled' },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'cancel-automation-run',
      arguments: {
        automationId: 'https://resend.com/automations/aut_1',
        runId: 'run_1',
      },
    });

    expect(result.isError).toBeFalsy();
    expect(cancel).toHaveBeenCalledWith({
      automationId: 'aut_1',
      runId: 'run_1',
    });
  });

  it('reports a run that already finished as an error', async () => {
    cancel.mockResolvedValue({
      data: null,
      error: {
        name: 'validation_error',
        message: 'This run has already finished.',
      },
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'cancel-automation-run',
      arguments: { automationId: 'aut_1', runId: 'run_1' },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      'This run has already finished.',
    );
  });
});

describe('retry-automation-run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('retries a failed run of the automation a dashboard URL points to and returns the new run ID', async () => {
    retry.mockResolvedValue({
      data: { object: 'automation_run', id: 'run_2' },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'retry-automation-run',
      arguments: {
        automationId: 'https://resend.com/automations/aut_1',
        runId: 'run_1',
      },
    });

    expect(result.isError).toBeFalsy();
    expect(retry).toHaveBeenCalledWith({
      automationId: 'aut_1',
      runId: 'run_1',
    });
    const text = (result.content as Array<{ type: string; text: string }>)
      .map((c) => c.text)
      .join('\n');
    expect(text).toContain('Automation run retried as a new run.');
    expect(text).toContain('Run ID: run_2');
  });

  it('resumes an over-quota run under the same run ID', async () => {
    retry.mockResolvedValue({
      data: { object: 'automation_run', id: 'run_1' },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'retry-automation-run',
      arguments: { automationId: 'aut_1', runId: 'run_1' },
    });

    expect(result.isError).toBeFalsy();
    const text = (result.content as Array<{ type: string; text: string }>)
      .map((c) => c.text)
      .join('\n');
    expect(text).toContain('Automation run will resume under the same run ID.');
    expect(text).toContain('Run ID: run_1');
  });

  it('reports a run that cannot be retried as an error', async () => {
    retry.mockResolvedValue({
      data: null,
      error: {
        name: 'validation_error',
        message: 'This run was already retried.',
      },
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'retry-automation-run',
      arguments: { automationId: 'aut_1', runId: 'run_1' },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      'This run was already retried.',
    );
  });
  it('reports a plan still over its automation run limit as an error', async () => {
    retry.mockResolvedValue({
      data: null,
      error: {
        name: 'run_quota_exceeded',
        statusCode: 429,
        message: "You have reached your plan's automation run limit.",
      },
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'retry-automation-run',
      arguments: { automationId: 'aut_1', runId: 'run_1' },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('run_quota_exceeded');
  });
});

describe('get-automation-runs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('filters the run list by the skipped status', async () => {
    listRuns.mockResolvedValue({
      data: {
        object: 'list',
        has_more: false,
        data: [
          {
            id: 'run_1',
            status: 'skipped',
            started_at: '2026-08-27T10:00:00.000Z',
            completed_at: '2026-08-30T10:00:01.000Z',
            created_at: '2026-08-27T10:00:00.000Z',
          },
        ],
      },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'get-automation-runs',
      arguments: { automationId: 'aut_1', status: 'skipped' },
    });

    expect(result.isError).toBeFalsy();
    expect(listRuns).toHaveBeenCalledWith({
      automationId: 'aut_1',
      status: 'skipped',
    });
  });
  it('shows the reason on failed and skipped runs only', async () => {
    listRuns.mockResolvedValue({
      data: {
        object: 'list',
        has_more: false,
        data: [
          {
            id: 'run_failed',
            status: 'failed',
            status_reason: 'missing_variable',
            started_at: '2026-08-27T10:00:00.000Z',
            completed_at: '2026-08-27T10:00:02.000Z',
            created_at: '2026-08-27T10:00:00.000Z',
          },
          {
            id: 'run_skipped',
            status: 'skipped',
            status_reason: 'contact_deleted',
            started_at: '2026-08-27T11:00:00.000Z',
            completed_at: '2026-08-27T11:00:01.000Z',
            created_at: '2026-08-27T11:00:00.000Z',
          },
          {
            id: 'run_completed',
            status: 'completed',
            started_at: '2026-08-27T12:00:00.000Z',
            completed_at: '2026-08-27T12:00:05.000Z',
            created_at: '2026-08-27T12:00:00.000Z',
          },
        ],
      },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'get-automation-runs',
      arguments: { automationId: 'aut_1' },
    });

    const texts = (result.content as { text: string }[]).map((c) => c.text);
    expect(texts.find((t) => t.includes('run_failed'))).toContain(
      'Reason: missing_variable',
    );
    expect(texts.find((t) => t.includes('run_skipped'))).toContain(
      'Reason: contact_deleted',
    );
    expect(texts.find((t) => t.includes('run_completed'))).not.toContain(
      'Reason:',
    );
  });

  it('shows the reason when getting a single skipped run', async () => {
    getRun.mockResolvedValue({
      data: {
        object: 'automation_run',
        id: 'run_skipped',
        status: 'skipped',
        status_reason: 'contact_deleted',
        started_at: '2026-08-27T11:00:00.000Z',
        completed_at: '2026-08-27T11:00:01.000Z',
        created_at: '2026-08-27T11:00:00.000Z',
        steps: [],
      },
      error: null,
    });
    const client = await makeClient();

    const result = await client.callTool({
      name: 'get-automation-runs',
      arguments: { automationId: 'aut_1', runId: 'run_skipped' },
    });

    const texts = (result.content as { text: string }[]).map((c) => c.text);
    expect(texts[0]).toContain('Run ID: run_skipped');
    expect(texts[0]).toContain('Reason: contact_deleted');
  });
});

describe('variable path guidance', () => {
  it('lists the allowed var prefixes and says others are rejected', async () => {
    const client = await makeClient();
    const { tools } = await client.listTools();
    const description =
      tools.find((t) => t.name === 'create-automation')?.description ?? '';

    expect(description).toContain('{ "var": "wait_events.<event>.<field>" }');
    expect(description).toContain(
      '"var" is a path that starts with event., contact. or wait_events.',
    );
    expect(description).toContain('{ "var": "firstName" }');
    expect(description).toContain('Other prefixes are rejected.');
    expect(description).toContain(
      '<event> is the event name an earlier wait_for_event step waited for',
    );
  });
});

describe('enable checks guidance', () => {
  it('explains the 422 when turning an automation on', async () => {
    const client = await makeClient();
    const { tools } = await client.listTools();
    const description =
      tools.find((t) => t.name === 'update-automation')?.description ?? '';

    expect(description).toContain(
      'Turning an automation on (status "enabled" while it is "disabled" or "draining") checks each send email step against its template\'s current published version.',
    );
    expect(description).toContain(
      'the API returns a 422 whose message names the first failing step, as `Step "<key>": <message>`',
    );
    expect(description).toContain(
      'Repeat until it turns on, because each attempt reports only one step.',
    );
  });
});

describe('topic_update guidance', () => {
  it('documents the step for create and update', async () => {
    const client = await makeClient();
    const { tools } = await client.listTools();

    for (const name of ['create-automation', 'update-automation']) {
      const tool = tools.find((t) => t.name === name);
      const description = tool?.description ?? '';
      expect(description).toContain('### topic_update');
      expect(description).toContain('"subscription": "opt_in" | "opt_out"');
      expect(description).toContain(
        'Opting in does not clear a global unsubscribe',
      );
      expect(JSON.stringify(tool?.inputSchema)).toContain(
        'add_to_segment, topic_update.',
      );
    }
  });
});
