import type { McpServer } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { z } from 'zod';

export const SUBMIT_FEEDBACK_TOOL_NAME = 'submit-feedback';

const MAX_METADATA_BYTES = 8_192;

export const FEEDBACK_HINT = `If this tool fails unexpectedly or its result is confusing, report it with ${SUBMIT_FEEDBACK_TOOL_NAME}.`;

const SUBMIT_FEEDBACK_TOOL = {
  title: 'Submit Feedback',
  description: `**Purpose:** Submit feedback about Resend or this MCP server to the Resend team.

**When to use:**
- A Resend tool failed in a way that looks like a bug, or its result was confusing
- A Resend feature is confusing or doesn't work as expected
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
      .refine(
        (metadata) =>
          Buffer.byteLength(JSON.stringify(metadata)) <= MAX_METADATA_BYTES,
        `metadata must not be larger than ${MAX_METADATA_BYTES} bytes of JSON`,
      )
      .optional()
      .describe(
        `Optional short context that helps reproduce the problem, such as the tool name or error code. Keep the feedback itself in message. At most ${MAX_METADATA_BYTES} bytes of JSON.`,
      ),
  },
} as const;

export function addFeedbackTools(server: McpServer, resend: Resend) {
  server.registerTool(
    SUBMIT_FEEDBACK_TOOL_NAME,
    SUBMIT_FEEDBACK_TOOL,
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
