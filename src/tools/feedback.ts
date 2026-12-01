import type { McpServer } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { z } from 'zod';

export const SEND_FEEDBACK_TOOL_NAME = 'send-feedback';

export const FEEDBACK_HINT = `If this tool fails unexpectedly or its result is confusing, report it with ${SEND_FEEDBACK_TOOL_NAME}.`;

const SEND_FEEDBACK_TOOL = {
  title: 'Send Feedback',
  description: `**Purpose:** Send feedback about Resend or this MCP server to the Resend team.

**When to use:**
- A Resend tool failed in a way that looks like a bug, or its result was confusing
- The user asks to send feedback to Resend

**When not to use:** to ask for a tool or capability that doesn't exist yet.

Write the feedback in \`message\`: what you tried, what happened, and what you expected. Don't include API keys or other secrets.`,
  inputSchema: {
    message: z
      .string()
      .nonempty()
      .max(10_000)
      .describe('The feedback itself, with enough detail to act on it'),
    metadata: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Optional short context that helps reproduce the problem, such as the tool name or error code. Keep the feedback itself in message.',
      ),
  },
} as const;

export function addFeedbackTools(server: McpServer, resend: Resend) {
  server.registerTool(
    SEND_FEEDBACK_TOOL_NAME,
    SEND_FEEDBACK_TOOL,
    async ({ message, metadata }) => {
      const response = await resend.post<{ object: 'feedback'; id: string }>(
        '/feedback',
        { message, source: 'mcp', ...(metadata && { metadata }) },
      );

      if (response.error) {
        throw new Error(
          `Failed to send feedback: ${JSON.stringify(response.error)}`,
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: `Feedback sent to the Resend team (ID: ${response.data.id}).`,
          },
        ],
      };
    },
  );
}
