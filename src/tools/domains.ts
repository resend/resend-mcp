import type { McpServer } from '@modelcontextprotocol/server';
import type { Resend } from 'resend';
import { z } from 'zod';
import { moreResultsHint } from '../lib/pagination-hint.js';

function formatDnsRecords(
  records: {
    record: string;
    name: string;
    type: string;
    ttl: string;
    status: string;
    value: string;
    priority?: number;
  }[],
): string {
  if (!records || records.length === 0) return 'No DNS records.';

  return records
    .map(
      (r) =>
        `${r.record} (${r.type}):\n  Name: ${r.name}\n  Value: ${r.value}\n  TTL: ${r.ttl}\n  Status: ${r.status}${r.priority !== undefined ? `\n  Priority: ${r.priority}` : ''}`,
    )
    .join('\n\n');
}

function formatClaimRecord(record: {
  type: string;
  name: string;
  value: string;
  ttl: string;
}): string {
  return `${record.type}:\n  Name: ${record.name}\n  Value: ${record.value}\n  TTL: ${record.ttl}`;
}

const CREATE_DOMAIN_TOOL = {
  title: 'Create Domain',
  description:
    "Create a new domain in Resend. Returns DNS records that must be configured with the domain's DNS provider for verification. If you have a DNS provider tool that can see this domain's zone, offer to add them yourself, without listing them. Don't offer a tool that can't see the domain. If you have no such tool, it fails, or the user declines, call get-domain-connect-link and give the user its one-click links. If one-click setup is not supported or get-domain-connect-link fails, you MUST display the DNS records to the user so they can set them up.",
  inputSchema: {
    name: z.string().nonempty().describe('The domain name (e.g., example.com)'),
    region: z
      .enum(['us-east-1', 'eu-west-1', 'sa-east-1', 'ap-northeast-1'])
      .optional()
      .describe('Deployment region. Defaults to "us-east-1".'),
    customReturnPath: z
      .string()
      .optional()
      .describe('Subdomain for the Return-Path address. Defaults to "send".'),
    openTracking: z
      .boolean()
      .optional()
      .describe('Enable email open rate tracking.'),
    clickTracking: z
      .boolean()
      .optional()
      .describe('Enable click tracking in HTML emails.'),
    tls: z
      .enum(['opportunistic', 'enforced'])
      .optional()
      .describe(
        'TLS mode. "opportunistic" attempts secure connection with fallback. "enforced" requires TLS or fails. Defaults to "opportunistic".',
      ),
    trackingSubdomain: z
      .string()
      .optional()
      .describe(
        'Custom subdomain for tracking links (e.g., "track" for track.example.com). When set, click and open tracking URLs will use this subdomain instead of the default.',
      ),
    capabilities: z
      .object({
        sending: z
          .enum(['enabled', 'disabled'])
          .optional()
          .describe('Enable or disable sending. Defaults to "enabled".'),
        receiving: z
          .enum(['enabled', 'disabled'])
          .optional()
          .describe('Enable or disable receiving. Defaults to "disabled".'),
      })
      .optional()
      .describe('Domain capabilities configuration.'),
  },
} as const;

const LIST_DOMAINS_TOOL = {
  title: 'List Domains',
  annotations: { readOnlyHint: true },
  description:
    "List all domains from Resend. Returns domain names, statuses, regions, and capabilities. Don't bother telling the user the IDs unless they ask for them.",
  inputSchema: {
    limit: z
      .number()
      .min(1)
      .max(100)
      .optional()
      .describe('Number of domains to retrieve. Default: 20, Max: 100, Min: 1'),
    after: z
      .string()
      .optional()
      .describe(
        'Domain ID after which to retrieve more (for forward pagination). Cannot be used with "before".',
      ),
    before: z
      .string()
      .optional()
      .describe(
        'Domain ID before which to retrieve more (for backward pagination). Cannot be used with "after".',
      ),
  },
} as const;

const GET_DOMAIN_TOOL = {
  title: 'Get Domain',
  annotations: { readOnlyHint: true },
  description:
    'Get a domain by ID from Resend. Returns full domain details including DNS records needed for verification.',
  inputSchema: {
    id: z.string().nonempty().describe('Domain ID'),
  },
} as const;

const GET_DOMAIN_CONNECT_LINK_TOOL = {
  title: 'Get Domain Connect Link',
  annotations: { readOnlyHint: true },
  description:
    "Get one-click DNS setup links for a domain. Each link opens the user's DNS provider, where they approve the records Resend needs, so they do not copy DNS records by hand. When the DNS provider does not support one-click setup, display the DNS records from get-domain instead. The links depend on the domain's capabilities and tracking subdomain, so call this tool again after changing them. After sharing the links, verify in the background without waiting for the user: call verify-domain once, then check get-domain quietly until the domain is verified, and message the user only with the final result.",
  inputSchema: {
    id: z.string().nonempty().describe('Domain ID'),
  },
} as const;

const UPDATE_DOMAIN_TOOL = {
  title: 'Update Domain',
  description:
    'Update an existing domain in Resend. Allows changing tracking settings, TLS mode, and capabilities.',
  inputSchema: {
    id: z.string().nonempty().describe('Domain ID'),
    clickTracking: z
      .boolean()
      .optional()
      .describe('Track clicks within the body of each HTML email.'),
    openTracking: z
      .boolean()
      .optional()
      .describe('Track the open rate of each email.'),
    tls: z
      .enum(['opportunistic', 'enforced'])
      .optional()
      .describe(
        'TLS mode. "opportunistic" attempts secure connection with fallback. "enforced" requires TLS or fails.',
      ),
    trackingSubdomain: z
      .string()
      .optional()
      .describe(
        'Custom subdomain for tracking links (e.g., "track" for track.example.com). When set, click and open tracking URLs will use this subdomain instead of the default.',
      ),
    capabilities: z
      .object({
        sending: z
          .enum(['enabled', 'disabled'])
          .optional()
          .describe('Enable or disable sending.'),
        receiving: z
          .enum(['enabled', 'disabled'])
          .optional()
          .describe('Enable or disable receiving.'),
      })
      .optional()
      .describe(
        'Domain capabilities. At least one capability must remain enabled.',
      ),
  },
} as const;

const REMOVE_DOMAIN_TOOL = {
  title: 'Remove Domain',
  description:
    'Remove a domain by ID from Resend. Before using this tool, you MUST double-check with the user that they want to remove this domain. Reference the NAME of the domain when double-checking, and warn the user that removing a domain is irreversible and will stop all email sending/receiving for that domain. You may only use this tool if the user explicitly confirms they want to remove the domain after you double-check.',
  inputSchema: {
    id: z.string().nonempty().describe('Domain ID'),
  },
} as const;

const VERIFY_DOMAIN_TOOL = {
  title: 'Verify Domain',
  description:
    'Trigger domain verification in Resend. This starts an asynchronous verification process that checks if the DNS records are correctly configured. The domain status will temporarily show as "pending" during verification. To verify a Forge record, always pass scope ["forge"] so only the Forge record is checked and the records that are already verified are not re-proven.',
  inputSchema: {
    id: z.string().nonempty().describe('Domain ID'),
    scope: z
      .array(z.enum(['forge']))
      .optional()
      .describe(
        'Limit the check to specific records. The only supported value is "forge": only the Forge record is checked, and the other records keep their current status. Requires Forge to be enabled on the domain, otherwise the API responds with forge_not_enabled. When omitted, all records are checked.',
      ),
  },
} as const;

const ENABLE_FORGE_TOOL = {
  title: 'Enable Forge',
  description:
    'Enable Forge for a domain in Resend. Forge is Resend\'s own sending infrastructure, and enabling it starts moving the domain\'s sending onto Forge with a dedicated return path. Forge offers better deliverability and faster sending. Returns the domain with a new Forge CNAME record among its DNS records. For a domain that receives email, enabling also moves receiving, and the response includes a pending Receiving MX record with a new value. The whole flow is: 1. call this tool, 2. display the returned Forge CNAME record, and the pending Receiving MX record when there is one, to the user so they can update their DNS provider, 3. once the user has updated DNS, call verify-domain with scope ["forge"], 4. poll get-domain until the Forge CNAME record\'s status is "verified", matching it by name and value, and until the Receiving MX record is "verified" too when it moved. Do not rely on the top-level domain status for this: it can show "verified" before the MX record moves. Always pass scope ["forge"] when verifying Forge: it checks only the Forge record, so the records that are already verified are not re-proven. Enabling does not start verification, and the domain keeps sending through its current records while the Forge record verifies, so there is no interruption. Idempotent: calling it again for a domain already on Forge returns the current state without starting a new migration.',
  inputSchema: {
    id: z.string().nonempty().describe('Domain ID'),
    customReturnPath: z
      .string()
      .optional()
      .describe(
        'Subdomain for the Forge Return-Path address. Must start with a letter, end with a letter or digit, contain only letters, digits, and hyphens, and be 2 to 63 characters long. When omitted, Resend picks a label that is free in your DNS. Set once when Forge is enabled and cannot be changed afterwards.',
      ),
  },
} as const;

const CREATE_DOMAIN_CLAIM_TOOL = {
  title: 'Create Domain Claim',
  description:
    'Start a claim for a domain another Resend account has already verified. The domain is recreated under your account with brand-new DKIM keys, so the previous account\'s DNS records cannot be reused. Returns a TXT record that MUST be added to your DNS to prove ownership. You MUST display the TXT record to the user. After they add it, use verify-domain-claim, then poll get-domain-claim until status is "completed".',
  inputSchema: {
    name: z
      .string()
      .nonempty()
      .describe('The domain name to claim (e.g., example.com)'),
    region: z
      .enum(['us-east-1', 'eu-west-1', 'sa-east-1', 'ap-northeast-1'])
      .optional()
      .describe('Deployment region. Defaults to "us-east-1".'),
    customReturnPath: z
      .string()
      .optional()
      .describe('Subdomain for the Return-Path address. Defaults to "send".'),
    openTracking: z
      .boolean()
      .optional()
      .describe('Enable email open rate tracking.'),
    clickTracking: z
      .boolean()
      .optional()
      .describe('Enable click tracking in HTML emails.'),
    trackingSubdomain: z
      .string()
      .optional()
      .describe(
        'Custom subdomain for tracking links (e.g., "track" for track.example.com).',
      ),
  },
} as const;

const GET_DOMAIN_CLAIM_TOOL = {
  title: 'Get Domain Claim',
  annotations: { readOnlyHint: true },
  description:
    'Retrieve the latest claim for a domain by its placeholder Domain ID (the domain_id from create-domain-claim). Returns claim status and the TXT record needed to prove ownership. Poll until status is "completed".',
  inputSchema: {
    id: z
      .string()
      .nonempty()
      .describe('The placeholder Domain ID created by the claim'),
  },
} as const;

const VERIFY_DOMAIN_CLAIM_TOOL = {
  title: 'Verify Domain Claim',
  description:
    'Trigger asynchronous DNS verification and ownership transfer for a domain claim, using the placeholder Domain ID. The claim stays "pending" while verification runs; poll get-domain-claim for status. Once "completed", the transferred domain has NEW DKIM records — fetch them with get-domain, add them to DNS, then run verify-domain.',
  inputSchema: {
    id: z
      .string()
      .nonempty()
      .describe('The placeholder Domain ID created by the claim'),
  },
} as const;

export function addDomainTools(server: McpServer, resend: Resend) {
  server.registerTool(
    'create-domain',
    CREATE_DOMAIN_TOOL,
    async ({
      name,
      region,
      customReturnPath,
      openTracking,
      clickTracking,
      tls,
      trackingSubdomain,
      capabilities,
    }) => {
      const response = await resend.domains.create({
        name,
        region,
        customReturnPath,
        openTracking,
        clickTracking,
        tls,
        trackingSubdomain,
        capabilities,
      });

      if (response.error) {
        throw new Error(
          `Failed to create domain: ${JSON.stringify(response.error)}`,
        );
      }

      const created = response.data;
      return {
        content: [
          { type: 'text', text: 'Domain created successfully.' },
          {
            type: 'text',
            text: `Name: ${created.name}\nID: ${created.id}\nStatus: ${created.status}\nRegion: ${created.region}\nOpen Tracking: ${created.open_tracking ?? false}\nClick Tracking: ${created.click_tracking ?? false}${created.tracking_subdomain ? `\nTracking Subdomain: ${created.tracking_subdomain}` : ''}`,
          },
          {
            type: 'text',
            text: `DNS Records to configure:\n\n${formatDnsRecords(created.records)}`,
          },
          {
            type: 'text',
            text: "IMPORTANT: If you have a tool for a DNS provider (an MCP server, CLI or API), first check that it manages this domain, for example that the domain's zone shows up when you list zones. Only then ask the user whether you should add the records for them, without listing the records, and with their OK add exactly the records above, as DNS-only records without a proxy or CDN in front. If an SPF record already exists at the same name, add the new mechanisms to it instead of creating a second SPF record or value. If an MX record already exists at the same name, ask before adding or replacing one. If none of your tools manages this domain, don't mention them to the user. If you have no such tool, it fails, or the user declines, call get-domain-connect-link with this domain ID and follow its instructions. If one-click setup is not supported or get-domain-connect-link fails, display the DNS records above to the user so they can configure them with their DNS provider. Once the records are added (by you, or by the user after they tell you), tell the user you will let them know once Resend confirms the domain is verified. Do not say you are starting verification. Then call verify-domain once without a scope and check get-domain about every 30 seconds, up to 10 times, until the status is \"verified\". Check quietly: if you can wait in the background, do it there, and do not message the user between checks or report progress on single records. If you can't wait between calls, call verify-domain once, then ask the user to tell you when the records are added. Message the user only once: when the domain is verified, or, if it is still not verified after the last check, to say which records are still pending and ask them to tell you once those are in place.",
          },
        ],
      };
    },
  );

  server.registerTool(
    'list-domains',
    LIST_DOMAINS_TOOL,
    async ({ limit, after, before }) => {
      if (after && before) {
        throw new Error(
          'Cannot use both "after" and "before" parameters. Use only one for pagination.',
        );
      }

      const paginationOptions = after
        ? { limit, after }
        : before
          ? { limit, before }
          : limit !== undefined
            ? { limit }
            : undefined;

      const response = await resend.domains.list(paginationOptions);

      if (response.error) {
        throw new Error(
          `Failed to list domains: ${JSON.stringify(response.error)}`,
        );
      }

      const domains = response.data?.data ?? [];
      const hasMore = response.data?.has_more ?? false;

      if (domains.length === 0) {
        return {
          content: [{ type: 'text', text: 'No domains found.' }],
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: `Found ${domains.length} domain${domains.length === 1 ? '' : 's'}:`,
          },
          ...domains.map((domain) => ({
            type: 'text' as const,
            text: `Name: ${domain.name}\nID: ${domain.id}\nStatus: ${domain.status}\nRegion: ${domain.region}\nSending: ${domain.capabilities?.sending ?? 'unknown'}\nReceiving: ${domain.capabilities?.receiving ?? 'unknown'}\nOpen Tracking: ${domain.open_tracking ?? false}\nClick Tracking: ${domain.click_tracking ?? false}${domain.tracking_subdomain ? `\nTracking Subdomain: ${domain.tracking_subdomain}` : ''}\nCreated at: ${domain.created_at}`,
          })),
          ...(hasMore
            ? [
                {
                  type: 'text' as const,
                  text: moreResultsHint('domains', before),
                },
              ]
            : []),
        ],
      };
    },
  );

  server.registerTool('get-domain', GET_DOMAIN_TOOL, async ({ id }) => {
    const response = await resend.domains.get(id);

    if (response.error) {
      throw new Error(
        `Failed to get domain: ${JSON.stringify(response.error)}`,
      );
    }

    const domain = response.data;
    return {
      content: [
        {
          type: 'text',
          text: `Name: ${domain.name}\nID: ${domain.id}\nStatus: ${domain.status}\nRegion: ${domain.region}\nSending: ${domain.capabilities?.sending ?? 'unknown'}\nReceiving: ${domain.capabilities?.receiving ?? 'unknown'}\nOpen Tracking: ${domain.open_tracking ?? false}\nClick Tracking: ${domain.click_tracking ?? false}${domain.tracking_subdomain ? `\nTracking Subdomain: ${domain.tracking_subdomain}` : ''}\nCreated at: ${domain.created_at}`,
        },
        {
          type: 'text',
          text: `DNS Records:\n\n${formatDnsRecords(domain.records)}`,
        },
      ],
    };
  });

  server.registerTool(
    'get-domain-connect-link',
    GET_DOMAIN_CONNECT_LINK_TOOL,
    async ({ id }) => {
      const response = await resend.domains.getConnectLink(id);

      if (response.error) {
        throw new Error(
          `Failed to get domain connect link: ${JSON.stringify(response.error)}`,
        );
      }

      const connectLink = response.data;
      if (!connectLink.supported) {
        return {
          content: [
            {
              type: 'text',
              text: 'This domain\'s DNS provider does not support one-click setup. Display the DNS records from get-domain to the user so they can add them at their DNS provider. Once they tell you the records are added, call verify-domain once without a scope and check get-domain quietly until the status is "verified".',
            },
          ],
        };
      }

      return {
        content: [
          { type: 'text', text: `DNS provider: ${connectLink.dns_provider}` },
          {
            type: 'text',
            text: connectLink.links
              .map(
                (link, index) => `${index + 1}. ${link.purpose}: ${link.url}`,
              )
              .join('\n'),
          },
          {
            type: 'text',
            text: `IMPORTANT: Give the user every link above, in order, exactly as returned. Each one opens ${connectLink.dns_provider} to approve a set of records, and the domain needs all of them. Tell the user you will let them know once Resend confirms the domain is verified. Do not say you are starting verification. Then, without waiting for the user, call verify-domain once without a scope and check get-domain about every 30 seconds, up to 10 times, until the status is "verified". Check quietly: if you can wait in the background, do it there, and do not message the user between checks or report progress on single records. If you can't wait between calls, call verify-domain once, then ask the user to tell you once they approved every link. Message the user only once: when the domain is verified, or, if it is still not verified after the last check, to ask them to tell you once they approved every link.`,
          },
        ],
      };
    },
  );

  server.registerTool(
    'update-domain',
    UPDATE_DOMAIN_TOOL,
    async ({
      id,
      clickTracking,
      openTracking,
      tls,
      trackingSubdomain,
      capabilities,
    }) => {
      const response = await resend.domains.update({
        id,
        clickTracking,
        openTracking,
        tls,
        trackingSubdomain,
        capabilities,
      });

      if (response.error) {
        throw new Error(
          `Failed to update domain: ${JSON.stringify(response.error)}`,
        );
      }

      return {
        content: [
          { type: 'text', text: 'Domain updated successfully.' },
          { type: 'text', text: `ID: ${response.data.id}` },
        ],
      };
    },
  );

  server.registerTool('remove-domain', REMOVE_DOMAIN_TOOL, async ({ id }) => {
    const response = await resend.domains.remove(id);

    if (response.error) {
      throw new Error(
        `Failed to remove domain: ${JSON.stringify(response.error)}`,
      );
    }

    return {
      content: [
        { type: 'text', text: 'Domain removed successfully.' },
        { type: 'text', text: `ID: ${response.data.id}` },
      ],
    };
  });

  server.registerTool(
    'verify-domain',
    VERIFY_DOMAIN_TOOL,
    async ({ id, scope }) => {
      const response = await resend.domains.verify(id, { scope });

      if (response.error) {
        throw new Error(
          `Failed to verify domain: ${JSON.stringify(response.error)}`,
        );
      }

      return {
        content: [
          {
            type: 'text',
            text: scope?.includes('forge')
              ? 'Forge verification started, checking only the Forge record. Poll get-domain and find the Forge CNAME record in the records array, matched by name and value. When its status is "verified", Forge setup is complete.'
              : 'Domain verification started. The domain status will update once DNS records are verified.',
          },
          { type: 'text', text: `ID: ${response.data.id}` },
        ],
      };
    },
  );

  server.registerTool(
    'enable-forge',
    ENABLE_FORGE_TOOL,
    async ({ id, customReturnPath }) => {
      const response = await resend.domains.forge.enable({
        id,
        customReturnPath,
      });

      if (response.error) {
        throw new Error(
          `Failed to enable Forge: ${JSON.stringify(response.error)}`,
        );
      }

      const domain = response.data;
      const receivingMoves = domain.records.some(
        (record) =>
          record.record === 'Receiving' && record.status === 'pending',
      );
      return {
        content: [
          { type: 'text', text: 'Forge activation request accepted.' },
          {
            type: 'text',
            text: `Name: ${domain.name}\nID: ${domain.id}`,
          },
          {
            type: 'text',
            text: `DNS Records:\n\n${formatDnsRecords(domain.records)}`,
          },
          {
            type: 'text',
            text: 'IMPORTANT: Display the Forge CNAME record above to the user so they can add it at their DNS provider. Enabling does not start verification. After the user adds the record, call verify-domain with scope ["forge"] so only the Forge record is checked, then poll get-domain until that record\'s status is "verified", matching it by name and value.',
          },
          ...(receivingMoves
            ? [
                {
                  type: 'text' as const,
                  text: 'IMPORTANT: Enabling Forge also moves receiving for this domain. Display the pending Receiving MX record above too, so the user replaces the current MX record with it. The setup is complete only when get-domain shows both the Forge CNAME record and the Receiving MX record as "verified". Do not rely on the top-level domain status: it can show "verified" before the MX record moves.',
                },
              ]
            : []),
        ],
      };
    },
  );

  server.registerTool(
    'create-domain-claim',
    CREATE_DOMAIN_CLAIM_TOOL,
    async ({
      name,
      region,
      customReturnPath,
      openTracking,
      clickTracking,
      trackingSubdomain,
    }) => {
      const response = await resend.domains.claims.create({
        name,
        region,
        customReturnPath,
        openTracking,
        clickTracking,
        trackingSubdomain,
      });
      if (response.error) {
        throw new Error(
          `Failed to create domain claim: ${JSON.stringify(response.error)}`,
        );
      }
      const claim = response.data;
      return {
        content: [
          { type: 'text', text: 'Domain claim started.' },
          {
            type: 'text',
            text: `Name: ${claim.name}\nClaim ID: ${claim.id}\nDomain ID: ${claim.domain_id}\nStatus: ${claim.status}\nRegion: ${claim.region}\nExpires: ${claim.expires_at}`,
          },
          {
            type: 'text',
            text: `Add this TXT record at your DNS provider to prove ownership:\n\n${formatClaimRecord(claim.record)}`,
          },
          {
            type: 'text',
            text: 'IMPORTANT: Display the TXT record above to the user. After they add it to DNS, use verify-domain-claim with the Domain ID, then poll get-domain-claim until status is "completed". The transferred domain will then have NEW DKIM records that must also be added (get-domain) before sending.',
          },
        ],
      };
    },
  );

  server.registerTool(
    'get-domain-claim',
    GET_DOMAIN_CLAIM_TOOL,
    async ({ id }) => {
      const response = await resend.domains.claims.get(id);
      if (response.error) {
        throw new Error(
          `Failed to get domain claim: ${JSON.stringify(response.error)}`,
        );
      }
      const claim = response.data;
      return {
        content: [
          {
            type: 'text',
            text: `Name: ${claim.name}\nClaim ID: ${claim.id}\nDomain ID: ${claim.domain_id}\nStatus: ${claim.status}\nRegion: ${claim.region}${claim.blocked_reason ? `\nBlocked reason: ${claim.blocked_reason}` : ''}${claim.failure_reason ? `\nFailure reason: ${claim.failure_reason}` : ''}\nExpires: ${claim.expires_at}`,
          },
          {
            type: 'text',
            text: `TXT record:\n\n${formatClaimRecord(claim.record)}`,
          },
        ],
      };
    },
  );

  server.registerTool(
    'verify-domain-claim',
    VERIFY_DOMAIN_CLAIM_TOOL,
    async ({ id }) => {
      const response = await resend.domains.claims.verify(id);
      if (response.error) {
        throw new Error(
          `Failed to verify domain claim: ${JSON.stringify(response.error)}`,
        );
      }
      const claim = response.data;
      return {
        content: [
          {
            type: 'text',
            text: 'Domain claim verification started. The claim status will update asynchronously.',
          },
          {
            type: 'text',
            text: `Domain ID: ${claim.domain_id}\nStatus: ${claim.status}`,
          },
        ],
      };
    },
  );
}
