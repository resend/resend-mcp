import type {
  AutomationConnection,
  AutomationConnectionType,
  AutomationResponseConnection,
  AutomationResponseStep,
  AutomationStep,
  AutomationStepType,
} from 'resend';

// Steps use SDK types directly. The only abstraction is `next`/`branches`
// instead of a separate connections array — easier for LLMs to construct.

type WorkflowStepType = AutomationStepType | 'topic_update';

interface LinearStep {
  key: string;
  type: WorkflowStepType;
  config: Record<string, unknown>;
  next: string | null;
}

interface BranchingStep {
  key: string;
  type: WorkflowStepType;
  config: Record<string, unknown>;
  branches: Record<string, string | null>;
}

type WorkflowStep = LinearStep | BranchingStep;

export interface WorkflowDefinition {
  steps: WorkflowStep[];
}

// Step types that use branches instead of next
const BRANCHING_STEP_TYPES = {
  condition: ['condition_met', 'condition_not_met'],
  wait_for_event: ['event_received', 'timeout'],
} as const satisfies Partial<
  Record<AutomationStepType, readonly AutomationConnectionType[]>
>;

// API responses use snake_case; workflow configs use SDK input field names.
const RESPONSE_CONFIG_FIELDS = {
  trigger: { event_name: 'eventName' },
  delay: {},
  send_email: { reply_to: 'replyTo' },
  wait_for_event: { event_name: 'eventName', filter_rule: 'filterRule' },
  condition: {},
  contact_update: { first_name: 'firstName', last_name: 'lastName' },
  contact_delete: {},
  add_to_segment: { segment_id: 'segmentId' },
  skip_repeats: {},
  topic_update: { topic_id: 'topicId' },
} as const satisfies Record<WorkflowStepType, Record<string, string>>;

function hasBranches(step: WorkflowStep): step is BranchingStep {
  return 'branches' in step;
}

// -- Workflow → SDK options (extract next/branches into connections) --

export function workflowToSdkOptions(workflow: WorkflowDefinition): {
  steps: AutomationStep[];
  connections: AutomationConnection[];
} {
  const triggers = workflow.steps.filter((s) => s.type === 'trigger');
  if (triggers.length === 0) {
    throw new Error('Workflow must have exactly one "trigger" step.');
  }
  if (triggers.length > 1) {
    throw new Error(
      `Workflow must have exactly one "trigger" step, but found ${triggers.length}.`,
    );
  }

  const keys = workflow.steps.map((s) => s.key);
  const stepKeys = new Set(keys);
  if (stepKeys.size !== keys.length) {
    const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
    throw new Error(`Duplicate step keys: ${[...new Set(dupes)].join(', ')}`);
  }

  const steps: AutomationStep[] = [];
  const connections: AutomationConnection[] = [];

  for (const step of workflow.steps) {
    // Pass config through to SDK as-is
    steps.push({
      key: step.key,
      type: step.type,
      config: step.config,
    } as AutomationStep);

    if (hasBranches(step)) {
      for (const [branchType, target] of Object.entries(step.branches)) {
        if (target) {
          if (!stepKeys.has(target)) {
            throw new Error(
              `Step "${step.key}" references unknown step "${target}" in branches.${branchType}. Available steps: ${[...stepKeys].join(', ')}`,
            );
          }
          connections.push({
            from: step.key,
            to: target,
            type: branchType as AutomationConnectionType,
          });
        }
      }
    } else {
      if (step.next) {
        if (!stepKeys.has(step.next)) {
          throw new Error(
            `Step "${step.key}" references unknown step "${step.next}" in next. Available steps: ${[...stepKeys].join(', ')}`,
          );
        }
        connections.push({ from: step.key, to: step.next });
      }
    }
  }

  return { steps, connections };
}

// -- SDK response → Workflow (reconstruct next/branches from connections) --

type TopicUpdateResponseStep = {
  key: string;
  type: 'topic_update';
  config: Record<string, unknown>;
};

export function sdkResponseToWorkflow(
  responseSteps: readonly (AutomationResponseStep | TopicUpdateResponseStep)[],
  responseConnections: AutomationResponseConnection[],
): WorkflowDefinition {
  // Index connections by source step key
  const connectionsByFrom = new Map<
    string,
    Map<AutomationConnectionType, string>
  >();
  for (const conn of responseConnections) {
    if (!connectionsByFrom.has(conn.from)) {
      connectionsByFrom.set(conn.from, new Map());
    }
    connectionsByFrom.get(conn.from)!.set(conn.type, conn.to);
  }

  const steps: WorkflowStep[] = [];

  for (const step of responseSteps) {
    const config = { ...step.config };
    // Step types added to the API after this SDK version pass through as-is.
    for (const [apiField, sdkField] of Object.entries(
      RESPONSE_CONFIG_FIELDS[step.type] ?? {},
    )) {
      if (Object.hasOwn(config, apiField)) {
        config[sdkField] = config[apiField];
        delete config[apiField];
      }
    }

    const conns = connectionsByFrom.get(step.key);
    const branchTypes =
      BRANCHING_STEP_TYPES[step.type as keyof typeof BRANCHING_STEP_TYPES];

    if (branchTypes) {
      const branches: Record<string, string | null> = {};
      for (const bt of branchTypes) {
        branches[bt] = conns?.get(bt as AutomationConnectionType) ?? null;
      }
      steps.push({
        key: step.key,
        type: step.type,
        config,
        branches,
      });
    } else {
      steps.push({
        key: step.key,
        type: step.type,
        config,
        next: conns?.get('default') ?? null,
      });
    }
  }

  return { steps };
}
