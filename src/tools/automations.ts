import type { McpServer } from '@modelcontextprotocol/server';
import type { AutomationRunItem, Resend } from 'resend';
import { z } from 'zod';
import { moreResultsHint } from '../lib/pagination-hint.js';
import { extractIdFromUrl } from '../lib/url-parser.js';
import {
  sdkResponseToWorkflow,
  type WorkflowDefinition,
  workflowToSdkOptions,
} from '../lib/workflow-converter.js';

const WORKFLOW_GUIDANCE = `The workflow is a JSON object with one key: "steps" — an array of step objects.

Each step has: key (unique string), type, config, and either "next" (string|null) or "branches" (for branching steps).
Use keys like: "trigger", "send_email_1", "delay_1", "condition_1", "wait_event_1".

## Step types

### trigger — starts the automation when an event fires (required, exactly one)
config: { "eventName": "<event_name>" }
Uses "next".

### send_email — send an email using a published template
config: { "template": { "id": "<template_id>", "variables": { "<key>": "<value>" } }, "from": "Name <sender@example.com>", "subject": "Email subject", "replyTo": "<address>" }
**"from" and "subject" are resolved from the step config first, then fall back to the template.** If neither provides a "from" or a "subject", saving the automation fails. Best practice: always set "from" and "subject" on the step config so the automation is self-contained. Use list-domains to find verified domains for "from". "replyTo" and "variables" are optional. Variables can use { "var": "event.<field>" }, { "var": "contact.<field>" } or { "var": "wait_events.<event>.<field>" } for dynamic values. "var" is a path that starts with event., contact. or wait_events., and it is the only key: other prefixes like payload. or trigger., a bare field name like { "var": "firstName" }, and extra keys like "fallback" are rejected (set fallbacks on the template variable). In wait_events.<event>.<field>, <event> is the event name an earlier wait_for_event step waited for, e.g. { "var": "wait_events.user.upgraded.plan" }. For a fixed value pass it directly, e.g. "PLAN": "pro".
**Contact fields go through the step, not the template.** The template only reads the variables mapped here. To greet the contact by name, the template declares a variable (e.g. USER_FIRST_NAME) and the step maps it: "variables": { "USER_FIRST_NAME": { "var": "contact.first_name" } }. Set a fallbackValue on that template variable: a contact with no first name leaves it unset, and without a fallback the step fails for that contact. Never write {{{contact.first_name}}} or {{{contact.first_name|there}}} in the template: that is broadcast syntax, and saving the automation fails. {{{FIRST_NAME}}}, {{{LAST_NAME}}} and {{{EMAIL}}} are broadcast only too: here they render empty. Use your own key instead of declaring or mapping them. {{{RESEND_UNSUBSCRIBE_URL}}} is the exception: every send_email step fills it in with the contact's unsubscribe link, so use it in the template and never map it.
Uses "next".

### delay — pause the workflow
config: { "duration": "<human-readable>" }
Examples: "30 minutes", "1 hour", "2 days", "1 week". Max 30 days.
Uses "next".

### condition — conditional split based on contact or event data
config: A condition rule object:
  Single rule: { "type": "rule", "field": "event.<field>" or "contact.<field>", "operator": "<op>", "value": <value> }
  Compound: { "type": "and"|"or", "rules": [<rule>, ...] }
Operators: eq, neq, gt, gte, lt, lte, contains, starts_with, ends_with, exists, is_empty.
exists/is_empty do not require a value.
Uses "branches": { "condition_met": "<step_key>", "condition_not_met": "<step_key_or_null>" }

### wait_for_event — pause until a specific event arrives or timeout
config: { "eventName": "<event_name>", "timeout": "<human-readable>", "filterRule": <optional condition rule> }
For email lifecycle events use "resend:email.<opened|clicked|bounced|delivered|complained|failed|suppressed>".
Uses "branches": { "event_received": "<step_key>", "timeout": "<step_key_or_null>" }

### contact_update — update contact fields
config: { "firstName": "<value>", "lastName": "<value>", "unsubscribed": true|false, "properties": { "<key>": "<value>" } }
All fields optional. Values can use { "var": "event.<field>" }, { "var": "contact.<field>" } or { "var": "wait_events.<event>.<field>" } for dynamic data. Other prefixes are rejected.
Uses "next".

### contact_delete — remove the contact from the audience
config: {}
Uses "next".

### add_to_segment — add contact to a segment
config: { "segmentId": "<segment_id>" }
Uses "next".

### topic_update: opt the contact in or out of one topic
config: { "topicId": "<topic_id>", "subscription": "opt_in" | "opt_out" }
One topic per step. "subscription" is "opt_in" or "opt_out".
Opting in does not clear a global unsubscribe, and opting out of every topic does not set one.
The change is saved before the next step runs, so a later send_email on that topic uses the new subscription.
A missing or deleted topic is rejected when the automation is saved.
A completed step reports contact_id, topic_id, subscription, and changed. changed is false when the contact's subscription already matched, including when they had no saved choice and the topic default already matched.
Uses "next".

## Rules
1. Every step must be reachable from the trigger via next/branches.
2. Terminal steps have "next": null (or null branch values).
3. The workflow must be tree-shaped — no merging branches back together.

## Example: Linear drip campaign

{
  "steps": [
    { "key": "trigger", "type": "trigger", "config": { "eventName": "user.created" }, "next": "send_email_1" },
    { "key": "send_email_1", "type": "send_email", "config": { "template": { "id": "tmpl_123" }, "from": "Welcome <hello@example.com>", "subject": "Welcome!" }, "next": "delay_1" },
    { "key": "delay_1", "type": "delay", "config": { "duration": "3 days" }, "next": "send_email_2" },
    { "key": "send_email_2", "type": "send_email", "config": { "template": { "id": "tmpl_456" }, "from": "Welcome <hello@example.com>", "subject": "Getting started" }, "next": null }
  ]
}

## Example: Re-engagement with wait_for_event

{
  "steps": [
    { "key": "trigger", "type": "trigger", "config": { "eventName": "user.created" }, "next": "send_email_1" },
    { "key": "send_email_1", "type": "send_email", "config": { "template": { "id": "tmpl_789" }, "from": "Team <team@example.com>", "subject": "Welcome" }, "next": "wait_event_1" },
    { "key": "wait_event_1", "type": "wait_for_event", "config": { "eventName": "resend:email.opened", "timeout": "3 days" }, "branches": { "event_received": null, "timeout": "send_email_2" } },
    { "key": "send_email_2", "type": "send_email", "config": { "template": { "id": "tmpl_abc" }, "from": "Team <team@example.com>", "subject": "Did you miss this?" }, "next": null }
  ]
}

## Example: Condition branch

{
  "steps": [
    { "key": "trigger", "type": "trigger", "config": { "eventName": "trial.ended" }, "next": "condition_1" },
    { "key": "condition_1", "type": "condition", "config": { "type": "rule", "field": "event.converted", "operator": "eq", "value": true }, "branches": { "condition_met": "send_email_1", "condition_not_met": "send_email_2" } },
    { "key": "send_email_1", "type": "send_email", "config": { "template": { "id": "tmpl_thanks" }, "from": "Team <team@example.com>", "subject": "Thanks for upgrading!" }, "next": null },
    { "key": "send_email_2", "type": "send_email", "config": { "template": { "id": "tmpl_win_back" }, "from": "Team <team@example.com>", "subject": "We'd love to have you back" }, "next": null }
  ]
}`;

const workflowSchema = z
  .object({
    steps: z
      .array(
        z.object({
          key: z.string().describe('Unique identifier for this step.'),
          type: z
            .string()
            .describe(
              'Step type: trigger, send_email, delay, condition, wait_for_event, contact_update, contact_delete, add_to_segment, topic_update.',
            ),
          config: z
            .record(z.string(), z.unknown())
            .describe('Step configuration. See tool description for details.'),
          next: z
            .string()
            .nullable()
            .optional()
            .describe(
              'Key of the next step (for linear steps). null for terminal steps.',
            ),
          branches: z
            .record(z.string(), z.string().nullable())
            .optional()
            .describe(
              'Branch targets (for condition and wait_for_event steps).',
            ),
        }),
      )
      .describe('The workflow steps connected via next/branches.'),
  })
  .describe(
    'The workflow definition. See the tool description for the full schema and examples.',
  );

const CREATE_AUTOMATION_TOOL = {
  title: 'Create Automation',
  description: `**Purpose:** Create an automation workflow that triggers on events and executes a sequence of steps.

**When to use:**
- User wants to set up automated email sequences (welcome series, drip campaigns, re-engagement)
- User wants to automate actions based on events (update contacts, add to segments)

**Workflow:** manage-events (create event, if needed) → list-templates (to get template IDs) → get-template (to check if template has "from" and "subject" — if not, use list-domains to pick a verified domain for the step config) → create-automation → send-event (to test)

**Returns:** Automation ID and dashboard link.

${WORKFLOW_GUIDANCE}`,
  inputSchema: {
    name: z
      .string()
      .nonempty()
      .describe('Name for the automation (e.g., "Welcome Series")'),
    status: z
      .enum(['enabled', 'disabled'])
      .optional()
      .describe(
        'Initial status. Default: disabled (enable it later with update-automation). Use "enabled" to publish the workflow and turn the automation on right away.',
      ),
    workflow: workflowSchema,
  },
} as const;

const UPDATE_AUTOMATION_TOOL = {
  title: 'Update Automation',
  description: `**Purpose:** Update an automation's name, status, or workflow.

**When to use:**
- User wants to rename an automation
- User wants to turn an automation on (status: "enabled" publishes its latest workflow and turns it on). To stop one, use stop-automation
- User wants to modify the workflow steps

**Important:**
- To stop an automation, use stop-automation, which lets the user choose whether runs in progress finish or are cancelled. Setting status to "disabled" here also stops it, but always cancels each run in progress when it reaches its next step.
- To turn an automation on, set status to "enabled". If the automation is off ("disabled" or "draining"), this publishes its latest workflow (the unpublished draft, if there is one) and turns it on, so new events start runs. If it is already enabled and running a published workflow, nothing changes, and an unpublished draft stays unpublished.
- Turning an automation on checks its workflow first. If a check fails, the API returns a 422 validation_error, nothing is published, and the automation keeps its current status. The message says what to fix: the automation has no steps to run, it has no trigger step, its trigger is not connected to a step ("Connect the trigger to at least one step."), or a step is not valid, named as \`Step "<key>": <message>\` (for example a send_email step whose template is not published). Tell the user what fails and why, fix the template (and publish it) or the workflow, and turn the automation on again. Repeat until it turns on, because each attempt reports only one problem.
- If turning an automation on fails with a 409 resource_locked, the automation changed while it was being enabled. Try again.
- When updating the workflow, provide the complete new workflow: it replaces the existing one, including any unpublished draft.
- Use get-automation first to see the current workflow before making changes.

${WORKFLOW_GUIDANCE}`,
  inputSchema: {
    id: z
      .string()
      .nonempty()
      .describe(
        'Automation ID or Resend dashboard URL (e.g. https://resend.com/automations/<id>)',
      ),
    name: z.string().optional().describe('New name for the automation.'),
    status: z
      .enum(['enabled', 'disabled'])
      .optional()
      .describe(
        'New status. Use "enabled" to publish the latest workflow and turn the automation on. Fails with a validation error naming the step when a step is not valid. To stop the automation, use stop-automation instead of "disabled".',
      ),
    workflow: workflowSchema
      .optional()
      .describe(
        'New workflow definition. Replaces the existing workflow entirely.',
      ),
  },
} as const;

const GET_AUTOMATION_TOOL = {
  title: 'Get Automation',
  annotations: { readOnlyHint: true },
  description: `**Purpose:** Get details of a specific automation (with its workflow) or list all automations.

**Modes:**
- With \`id\`: Returns full automation details including the workflow definition.
- Without \`id\`: Lists all automations with optional status filter and pagination.

**When to use:**
- User asks "show me my automations" or "what automations do I have?"
- User wants to inspect a specific automation's workflow
- Before update-automation, to see the current workflow`,
  inputSchema: {
    id: z
      .string()
      .optional()
      .describe(
        'Automation ID or Resend dashboard URL (e.g. https://resend.com/automations/<id>). If omitted, lists all automations.',
      ),
    status: z
      .enum(['enabled', 'disabled'])
      .optional()
      .describe('Filter by status (for list mode only).'),
    limit: z
      .number()
      .min(1)
      .max(100)
      .optional()
      .describe('Number of automations to retrieve (for list mode).'),
    after: z
      .string()
      .optional()
      .describe('Cursor for forward pagination (for list mode).'),
    before: z
      .string()
      .optional()
      .describe('Cursor for backward pagination (for list mode).'),
  },
} as const;

const DUPLICATE_AUTOMATION_TOOL = {
  title: 'Duplicate Automation',
  description:
    'Duplicate an existing automation by ID or Resend dashboard URL. Creates a copy with its own ID, including the steps and connections of the original. Use this when the user wants a new automation based on one they already have, instead of rebuilding the workflow from scratch. The copy starts disabled and does not run until it is enabled. Use update-automation on the new ID to rename it or change its workflow, then set status to "enabled" to publish it and turn it on.',
  inputSchema: {
    id: z
      .string()
      .nonempty()
      .describe(
        'Automation ID or Resend dashboard URL (e.g. https://resend.com/automations/<id>) of the automation to duplicate',
      ),
  },
} as const;

const REMOVE_AUTOMATION_TOOL = {
  title: 'Remove Automation',
  description:
    'Remove an automation by ID or Resend dashboard URL. Before using this tool, you MUST double-check with the user that they want to remove this automation. Reference the NAME of the automation when confirming, and warn the user that removal is irreversible and will stop all future runs. You may only use this tool if the user explicitly confirms.',
  inputSchema: {
    id: z
      .string()
      .nonempty()
      .describe(
        'Automation ID or Resend dashboard URL (e.g. https://resend.com/automations/<id>)',
      ),
  },
} as const;

function formatRunSummary(run: AutomationRunItem, idLabel = 'ID') {
  const lines = [`${idLabel}: ${run.id}`, `Status: ${run.status}`];
  if (run.status_reason) {
    lines.push(`Reason: ${run.status_reason}`);
  }
  lines.push(
    `Started: ${run.started_at ?? 'not started'}`,
    `Completed: ${run.completed_at ?? 'in progress'}`,
    `Created: ${run.created_at}`,
  );
  return lines.join('\n');
}

const GET_AUTOMATION_RUNS_TOOL = {
  title: 'Get Automation Runs',
  annotations: { readOnlyHint: true },
  description: `**Purpose:** List runs for an automation, or get details of a specific run.

**Modes:**
- With \`runId\`: Returns detailed run info with step-by-step execution status, outputs, and errors. Failed and skipped runs include the reason they ended.
- Without \`runId\`: Lists runs for the automation with optional status filter. Failed and skipped runs include the reason they ended (for example missing_variable or contact_deleted).

**When to use:**
- User wants to see if an automation is working
- User wants to debug a failed automation run
- User asks "why did this automation fail?" or "show me recent runs"

**Run statuses:**
- running: still going, including while it waits in a delay or wait_for_event step
- quota_exceeded: stopped at the plan's automation run limit. Once the plan has runs left, retry it with retry-automation-run and it resumes under the same run ID
- completed: every step on the run's path finished
- failed: a step hit an error it could not recover from. If it failed with an internal error in the last 30 days, retry it with retry-automation-run, which starts a new run. If it failed because of its setup, such as an unverified domain or a missing template, fix the automation instead
- cancelled: stopped on purpose, not by an error. Someone cancelled the run, stopped the automation and its runs, or disabled or deleted the automation while the run was in progress
- skipped: ended on its own because it could no longer continue. Not an error, nothing to fix, and it cannot be cancelled. The step it ended at has the reason, for example contact_deleted when the run's contact was deleted while the run was in progress

Every run is for one contact, the one named in the event that triggered it. A run cannot go on without it.
For cancelled and skipped runs, steps that already finished stay finished and emails already sent are not recalled.
**Step statuses:** pending, running, completed, failed, skipped, waiting

When a skipped step has output.reason, it says why it was skipped:
- send_email: contact_unsubscribed, contact_opted_out_of_topic or recipient_suppressed
- any step: contact_deleted, which ends the run as skipped
Steps skipped because the run was cancelled or the automation was stopped have no output.
With recipient_suppressed the email was still created but not delivered: the output has its email_id, it shows as suppressed in the email logs, and the run can still be completed.
A completed send_email step means Resend accepted the email, not that it was delivered.`,
  inputSchema: {
    automationId: z
      .string()
      .nonempty()
      .describe(
        'The automation ID or Resend dashboard URL (e.g. https://resend.com/automations/<id>)',
      ),
    runId: z
      .string()
      .optional()
      .describe(
        'Specific run ID to get details for. If omitted, lists all runs.',
      ),
    status: z
      .enum([
        'running',
        'quota_exceeded',
        'completed',
        'failed',
        'cancelled',
        'skipped',
      ])
      .optional()
      .describe('Filter runs by status (for list mode only).'),
    limit: z
      .number()
      .min(1)
      .max(100)
      .optional()
      .describe('Number of runs to retrieve (for list mode).'),
    after: z
      .string()
      .optional()
      .describe('Cursor for forward pagination (for list mode).'),
    before: z
      .string()
      .optional()
      .describe('Cursor for backward pagination (for list mode).'),
  },
} as const;

const STOP_AUTOMATION_TOOL = {
  title: 'Stop Automation',
  annotations: {
    readOnlyHint: false,
    openWorldHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  description: `**Purpose:** Stop an automation so it starts no new runs.

**Before using this tool:** Ask the user whether the runs in progress should finish or be cancelled, unless they already said. Reference the NAME of the automation when asking. You may only use this tool if the user explicitly confirms.

**Two ways to stop:**
- \`drain: false\` (default): the automation becomes \`disabled\` right away. Runs in progress and runs held at the plan's automation run limit (status quota_exceeded) are cancelled, so their contacts get no further emails from them. This can't be undone.
- \`drain: true\`: the automation starts no new runs, and the runs in progress finish and send their remaining emails. Runs held at the plan's automation run limit (status quota_exceeded) are still cancelled. The returned status is \`draining\` while runs are still in progress, and the automation becomes \`disabled\` on its own once they finish. If no run is in progress, the status is \`disabled\` right away.

To turn the automation back on, use update-automation with status "enabled".`,
  inputSchema: {
    id: z
      .string()
      .nonempty()
      .describe(
        'Automation ID or Resend dashboard URL (e.g. https://resend.com/automations/<id>)',
      ),
    drain: z
      .boolean()
      .optional()
      .describe(
        'true lets the runs in progress finish (status "draining" until they do), but runs held at the plan\'s automation run limit (status quota_exceeded) are still cancelled. false or omitted cancels them and disables the automation right away. Ask the user which they want.',
      ),
  },
} as const;

const CANCEL_AUTOMATION_RUN_TOOL = {
  title: 'Cancel Automation Run',
  annotations: {
    readOnlyHint: false,
    openWorldHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  description:
    'Cancel one automation run that has not finished (status running or quota_exceeded). Its remaining steps are skipped, so the contact gets no further emails from this run. Other runs and the automation itself keep going; to stop new runs, use stop-automation. Before using this tool, you MUST double-check with the user that they want to cancel this run. Reference the automation NAME and the run ID when confirming, and warn the user that cancelling is irreversible. You may only use this tool if the user explicitly confirms. Cancelling a run that is already cancelled succeeds and changes nothing. Fails if the run has already completed, failed or been skipped.',
  inputSchema: {
    automationId: z
      .string()
      .nonempty()
      .describe(
        'The automation ID or Resend dashboard URL (e.g. https://resend.com/automations/<id>)',
      ),
    runId: z
      .string()
      .nonempty()
      .describe(
        'The ID of the run to cancel. Find it with get-automation-runs, status "running" or "quota_exceeded".',
      ),
  },
} as const;

const RETRY_AUTOMATION_RUN_TOOL = {
  title: 'Retry Automation Run',
  annotations: {
    readOnlyHint: false,
    openWorldHint: false,
    destructiveHint: false,
    idempotentHint: false,
  },
  description:
    "Retry one automation run. Two kinds of run can be retried: a run with status quota_exceeded, which stopped at the plan's automation run limit, and a run with status failed that failed with an internal error in the last 30 days. A run stopped by the automation run limit resumes and keeps its run ID. A failed run is retried as a new run with a new run ID, which this tool returns; use get-automation-runs with it to follow the new run. A run that failed because of its setup, such as an unverified domain or a missing template, would fail the same way again, so fix the automation instead. The automation must be enabled. Fails with validation_error if the run can't be retried, for example because it failed because of its setup, already sent an email, failed more than 30 days ago, was already retried, its trigger changed since it ran, it is still running, it completed, was cancelled or skipped, or it is a test run. Fails with run_quota_exceeded if the plan is still over its automation run limit; the user can upgrade the plan or turn on pay-as-you-go, then retry the run. Before using this tool, you MUST double-check with the user that they want to retry this run. Reference the automation NAME and the run ID when confirming, and warn the user that the retried run can send emails to the contact. You may only use this tool if the user explicitly confirms.",
  inputSchema: {
    automationId: z
      .string()
      .nonempty()
      .describe(
        'The automation ID or Resend dashboard URL (e.g. https://resend.com/automations/<id>)',
      ),
    runId: z
      .string()
      .nonempty()
      .describe(
        'The ID of the run to retry. Find it with get-automation-runs, status "failed" or "quota_exceeded".',
      ),
  },
} as const;

export function addAutomationTools(server: McpServer, resend: Resend) {
  server.registerTool(
    'create-automation',
    CREATE_AUTOMATION_TOOL,
    async ({ name, status, workflow }) => {
      const { steps, connections } = workflowToSdkOptions(
        workflow as WorkflowDefinition,
      );

      const response = await resend.automations.create({
        name,
        ...(status ? { status } : {}),
        steps,
        connections,
      });

      if (response.error) {
        throw new Error(
          `Failed to create automation: ${JSON.stringify(response.error)}`,
        );
      }

      const id = response.data.id;
      return {
        content: [
          { type: 'text', text: 'Automation created successfully.' },
          { type: 'text', text: `Name: ${name}\nID: ${id}` },
          {
            type: 'text',
            text: `Preview: https://resend.com/automations/${id}/editor`,
          },
          {
            type: 'text',
            text: 'Next: Send an event with send-event to trigger this automation.',
          },
        ],
      };
    },
  );

  server.registerTool(
    'update-automation',
    UPDATE_AUTOMATION_TOOL,
    async ({ id: rawId, name, status, workflow }) => {
      const id = extractIdFromUrl(rawId, 'automations');
      const updateOptions: {
        name?: string;
        status?: 'enabled' | 'disabled';
        steps?: ReturnType<typeof workflowToSdkOptions>['steps'];
        connections?: ReturnType<typeof workflowToSdkOptions>['connections'];
      } = {};

      if (name !== undefined) updateOptions.name = name;
      if (status !== undefined) updateOptions.status = status;

      if (workflow !== undefined) {
        const { steps, connections } = workflowToSdkOptions(
          workflow as WorkflowDefinition,
        );
        updateOptions.steps = steps;
        updateOptions.connections = connections;
      }

      const response = await resend.automations.update(id, updateOptions);

      if (response.error) {
        throw new Error(
          `Failed to update automation: ${JSON.stringify(response.error)}`,
        );
      }

      const resultParts: Array<{ type: 'text'; text: string }> = [
        { type: 'text', text: 'Automation updated successfully.' },
        { type: 'text', text: `ID: ${response.data.id}` },
      ];

      if (status === 'disabled') {
        resultParts.push({
          type: 'text',
          text: 'The automation is now disabled. No new runs will start, and each run in progress is cancelled when it reaches its next step.',
        });
      }

      return { content: resultParts };
    },
  );

  server.registerTool(
    'get-automation',
    GET_AUTOMATION_TOOL,
    async ({ id: rawId, status, limit, after, before }) => {
      const id = rawId ? extractIdFromUrl(rawId, 'automations') : undefined;
      // Get single automation
      if (id) {
        const response = await resend.automations.get(id);

        if (response.error) {
          throw new Error(
            `Failed to get automation: ${JSON.stringify(response.error)}`,
          );
        }

        const automation = response.data;
        const workflow = sdkResponseToWorkflow(
          automation.steps,
          automation.connections,
        );

        return {
          content: [
            {
              type: 'text',
              text: `Name: ${automation.name}\nID: ${automation.id}\nStatus: ${automation.status}\nCreated: ${automation.created_at}\nUpdated: ${automation.updated_at ?? 'never'}`,
            },
            {
              type: 'text',
              text: `Workflow:\n${JSON.stringify(workflow, null, 2)}`,
            },
            {
              type: 'text',
              text: `Preview: https://resend.com/automations/${automation.id}/editor`,
            },
          ],
        };
      }

      // List automations
      if (after && before) {
        throw new Error(
          'Cannot use both "after" and "before". Use only one for pagination.',
        );
      }

      const paginationOptions = after
        ? { limit, after, ...(status ? { status } : {}) }
        : before
          ? { limit, before, ...(status ? { status } : {}) }
          : {
              ...(limit !== undefined ? { limit } : {}),
              ...(status ? { status } : {}),
            };

      const response = await resend.automations.list(paginationOptions);

      if (response.error) {
        throw new Error(
          `Failed to list automations: ${JSON.stringify(response.error)}`,
        );
      }

      const automations = response.data?.data ?? [];
      const hasMore = response.data?.has_more ?? false;

      if (automations.length === 0) {
        return {
          content: [{ type: 'text', text: 'No automations found.' }],
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: `Found ${automations.length} automation${automations.length === 1 ? '' : 's'}:`,
          },
          ...automations.map((a) => ({
            type: 'text' as const,
            text: `Name: ${a.name}\nID: ${a.id}\nStatus: ${a.status}\nCreated: ${a.created_at}`,
          })),
          ...(hasMore
            ? [
                {
                  type: 'text' as const,
                  text: moreResultsHint('automations', before),
                },
              ]
            : []),
        ],
      };
    },
  );

  server.registerTool(
    'duplicate-automation',
    DUPLICATE_AUTOMATION_TOOL,
    async ({ id: rawId }) => {
      const id = extractIdFromUrl(rawId, 'automations');
      const response = await resend.automations.duplicate(id);

      if (response.error) {
        throw new Error(
          `Failed to duplicate automation: ${JSON.stringify(response.error)}`,
        );
      }

      const newId = response.data.id;
      return {
        content: [
          { type: 'text', text: 'Automation duplicated successfully.' },
          { type: 'text', text: `New automation ID: ${newId}` },
          {
            type: 'text',
            text: `Preview: https://resend.com/automations/${newId}/editor`,
          },
        ],
      };
    },
  );

  server.registerTool(
    'remove-automation',
    REMOVE_AUTOMATION_TOOL,
    async ({ id: rawId }) => {
      const id = extractIdFromUrl(rawId, 'automations');
      const response = await resend.automations.remove(id);

      if (response.error) {
        throw new Error(
          `Failed to remove automation: ${JSON.stringify(response.error)}`,
        );
      }

      return {
        content: [
          { type: 'text', text: 'Automation removed successfully.' },
          { type: 'text', text: `ID: ${response.data.id}` },
        ],
      };
    },
  );

  server.registerTool(
    'get-automation-runs',
    GET_AUTOMATION_RUNS_TOOL,
    async ({
      automationId: rawAutomationId,
      runId,
      status,
      limit,
      after,
      before,
    }) => {
      const automationId = extractIdFromUrl(rawAutomationId, 'automations');
      // Get specific run
      if (runId) {
        const response = await resend.automations.runs.get({
          automationId,
          runId,
        });

        if (response.error) {
          throw new Error(
            `Failed to get automation run: ${JSON.stringify(response.error)}`,
          );
        }

        const run = response.data;
        const stepsSummary = run.steps
          .map(
            (s) =>
              `  ${s.key} (${s.type}): ${s.status}${s.error ? ` — Error: ${JSON.stringify(s.error)}` : ''}${s.output ? ` — Output: ${JSON.stringify(s.output)}` : ''}`,
          )
          .join('\n');

        return {
          content: [
            {
              type: 'text',
              text: formatRunSummary(run, 'Run ID'),
            },
            {
              type: 'text',
              text: `Steps:\n${stepsSummary}`,
            },
          ],
        };
      }

      // List runs
      if (after && before) {
        throw new Error(
          'Cannot use both "after" and "before". Use only one for pagination.',
        );
      }

      const runOptions = after
        ? { automationId, limit, after, ...(status ? { status } : {}) }
        : before
          ? { automationId, limit, before, ...(status ? { status } : {}) }
          : {
              automationId,
              ...(limit !== undefined ? { limit } : {}),
              ...(status ? { status } : {}),
            };

      const response = await resend.automations.runs.list(runOptions);

      if (response.error) {
        throw new Error(
          `Failed to list automation runs: ${JSON.stringify(response.error)}`,
        );
      }

      const runs = response.data?.data ?? [];
      const hasMore = response.data?.has_more ?? false;

      if (runs.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: 'No runs found for this automation.',
            },
          ],
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: `Found ${runs.length} run${runs.length === 1 ? '' : 's'}:`,
          },
          ...runs.map((run) => ({
            type: 'text' as const,
            text: formatRunSummary(run),
          })),
          ...(hasMore
            ? [
                {
                  type: 'text' as const,
                  text: moreResultsHint('runs', before),
                },
              ]
            : []),
          {
            type: 'text',
            text: 'Use get-automation-runs with a runId to see step-by-step details for a specific run.',
          },
        ],
      };
    },
  );

  server.registerTool(
    'stop-automation',
    STOP_AUTOMATION_TOOL,
    async ({ id: rawId, drain = false }) => {
      const id = extractIdFromUrl(rawId, 'automations');
      const response = await resend.post<{
        object: 'automation';
        id: string;
        status: 'disabled' | 'draining';
      }>(`/automations/${id}/stop`, { drain });

      if (response.error) {
        throw new Error(
          `Failed to stop automation: ${JSON.stringify(response.error)}`,
        );
      }

      let outcome: string;
      if (response.data.status === 'draining') {
        outcome =
          'The automation is draining. It starts no new runs, the runs in progress finish, and it becomes disabled once they do. Runs held at the automation run limit, if any, were cancelled.';
      } else if (drain) {
        outcome =
          'The automation is now disabled. No run was in progress. Runs held at the automation run limit, if any, were cancelled.';
      } else {
        outcome =
          'The automation is now disabled. Its runs in progress and runs held at the automation run limit were cancelled.';
      }

      return {
        content: [
          { type: 'text', text: outcome },
          {
            type: 'text',
            text: `ID: ${response.data.id}\nStatus: ${response.data.status}`,
          },
        ],
      };
    },
  );

  server.registerTool(
    'cancel-automation-run',
    CANCEL_AUTOMATION_RUN_TOOL,
    async ({ automationId: rawAutomationId, runId }) => {
      const automationId = extractIdFromUrl(rawAutomationId, 'automations');
      const response = await resend.automations.runs.cancel({
        automationId,
        runId,
      });

      if (response.error) {
        throw new Error(
          `Failed to cancel automation run: ${JSON.stringify(response.error)}`,
        );
      }

      return {
        content: [
          { type: 'text', text: 'Automation run cancelled.' },
          { type: 'text', text: `Run ID: ${response.data.id}` },
        ],
      };
    },
  );

  server.registerTool(
    'retry-automation-run',
    RETRY_AUTOMATION_RUN_TOOL,
    async ({ automationId: rawAutomationId, runId }) => {
      const automationId = extractIdFromUrl(rawAutomationId, 'automations');
      const response = await resend.automations.runs.retry({
        automationId,
        runId,
      });

      if (response.error) {
        throw new Error(
          `Failed to retry automation run: ${JSON.stringify(response.error)}`,
        );
      }

      const isNewRun = response.data.id !== runId;

      return {
        content: [
          {
            type: 'text',
            text: isNewRun
              ? 'Automation run retried as a new run.'
              : 'Automation run will resume under the same run ID.',
          },
          { type: 'text', text: `Run ID: ${response.data.id}` },
        ],
      };
    },
  );
}
