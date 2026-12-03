/**
 * Zod transcription of the platform's rendered wire shapes — the single source
 * of truth for both the console's types (`./types` infers from here) and the
 * fixture-conformance suite (`./schemas.test.ts`).
 *
 * Transcribed from the platform checkout (file:line cites below). Follow
 * .harness/rules/platform-contract.md when updating these types. Reference-wire
 * audit against `@anthropic-ai/sdk`'s generated types: docs/wire-divergences.md.
 *
 * **Verification instrument only.** Nothing here runs in the browser or the
 * proxy — no response is validated on the console's runtime path (plan 04
 * decision 2). Every consumer imports the inferred types from `./types`, and an
 * eslint rule keeps zod out of the client bundle.
 *
 * **Objects are `z.object`, not `z.strictObject`** — zod strips unknown keys
 * rather than rejecting them, so a platform that renders one extra field still
 * conforms (principle 3's wire-neutrality; principle 4's "no validation
 * stricter than the wire's"). `z.looseObject` appears only where the
 * transcription genuinely carries an index signature, because its inferred type
 * adds `[k: string]: unknown` — which would erase typo protection everywhere it
 * were used.
 *
 * Conventions (internal/api/wire.go, errors.go): timestamps are RFC 3339 UTC
 * strings; nullable timestamps are string|null; collections render [] and maps
 * render {} — never null.
 */
import { effortLevels } from "./model-effort";
import { z } from "zod";

// ---- agents (internal/api/agents.go:18-30, internal/domain/agent.go:59-67)

export const ModelRefSchema = z.object({
  id: z.string(),
  speed: z.enum(["standard", "fast"]).optional(), // omitted when unset
  effort: z.object({ type: z.enum(effortLevels) }).optional(),
  inference_geo: z.enum(["us", "global"]).optional(),
});

/** internal/api/wire.go:506-538 — normalized to exactly these three keys. */
export const SkillRefSchema = z.object({
  type: z.enum(["anthropic", "custom"]),
  skill_id: z.string(),
  version: z.string(), // "" is normalized to "latest" on write
});

/** internal/api/roster.go:45-55 — the stored coordinator roster. */
export const AgentRosterRefSchema = z.object({
  id: z.string(),
  type: z.literal("agent"),
  version: z.number(),
});

export const AgentMultiagentSchema = z.object({
  type: z.literal("coordinator"),
  agents: z.array(AgentRosterRefSchema).min(1).max(20),
});

export const AgentSchema = z.object({
  id: z.string(),
  type: z.literal("agent"),
  name: z.string(),
  version: z.number(),
  model: ModelRefSchema,
  system: z.string(),
  description: z.string(),
  tools: z.array(z.unknown()),
  mcp_servers: z.array(z.unknown()),
  skills: z.array(SkillRefSchema),
  multiagent: AgentMultiagentSchema.nullable(),
  metadata: z.record(z.string(), z.string()),
  created_at: z.string(),
  updated_at: z.string(), // on version entries: the version row's created_at
  archived_at: z.string().nullable(),
});

// ---- environments (internal/api/environments.go:18-28)

/** internal/api/environments.go:176 pins the two accepted values. */
export const NetworkingSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("unrestricted") }),
  z.object({
    type: z.literal("limited"),
    allowed_hosts: z.array(z.string()),
    allow_mcp_servers: z.boolean(),
    allow_package_managers: z.boolean(),
  }),
]);

export const PackagesSchema = z.object({
  apt: z.array(z.string()),
  cargo: z.array(z.string()),
  gem: z.array(z.string()),
  go: z.array(z.string()),
  npm: z.array(z.string()),
  pip: z.array(z.string()),
});

export const EnvironmentConfigSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("self_hosted") }),
  z.object({
    type: z.literal("cloud"),
    networking: NetworkingSchema,
    packages: PackagesSchema,
  }),
]);

export const EnvironmentSchema = z.object({
  id: z.string(),
  type: z.literal("environment"),
  name: z.string(),
  description: z.string(),
  config: EnvironmentConfigSchema,
  // environments.go:24 "single-tenant v1: always organization"; the parser
  // rejects `account` with "not supported yet" (:225).
  scope: z.literal("organization"),
  metadata: z.record(z.string(), z.string()),
  created_at: z.string(),
  updated_at: z.string(),
  archived_at: z.string().nullable(),
});

// ---- sessions (internal/api/sessions.go:40-58, internal/domain/session.go)

/** internal/domain/session.go:10-13. */
export const SessionStatusSchema = z.enum([
  "idle",
  "running",
  "rescheduling",
  "terminated",
]);

const MonetaryAmountSchema = z.object({
  amount: z.string(),
  currency: z.string(),
});

export const SessionUsageSchema = z.object({
  list_cost: MonetaryAmountSchema.nullish(),
  active_seconds: z.number().nonnegative().optional(),
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_read_input_tokens: z.number(),
  cache_creation: z.object({
    ephemeral_1h_input_tokens: z.number(),
    ephemeral_5m_input_tokens: z.number(),
  }),
});

/** internal/api/roster.go:58-81 — one resolved session roster member. */
export const SessionThreadAgentSchema = z.object({
  id: z.string(),
  type: z.literal("agent"),
  version: z.number(),
  name: z.string(),
  description: z.string(),
  model: ModelRefSchema,
  system: z.string(),
  tools: z.array(z.unknown()),
  mcp_servers: z.array(z.unknown()),
  skills: z.array(z.unknown()),
});

export const SessionMultiagentSchema = z.object({
  type: z.literal("coordinator"),
  agents: z.array(SessionThreadAgentSchema).min(1).max(20),
});

/** Immutable agent snapshot on a session (domain.ResolvedAgent). */
export const SessionAgentSchema = z.object({
  type: z.literal("agent"),
  id: z.string(),
  version: z.number(),
  name: z.string(),
  model: ModelRefSchema,
  system: z.string(),
  description: z.string(),
  tools: z.array(z.unknown()),
  mcp_servers: z.array(z.unknown()),
  skills: z.array(z.unknown()),
  multiagent: SessionMultiagentSchema.nullable(),
});

/** internal/api/sessionresources.go:fileResourceJSON. */
export const FileResourceSchema = z.object({
  id: z.string(),
  type: z.literal("file"),
  file_id: z.string(),
  mount_path: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** internal/api/sessionresources.go:repoResourceJSON and memoryResourceJSON. */
export const SessionResourceSchema = z.discriminatedUnion("type", [
  FileResourceSchema,
  z.object({
    id: z.string(),
    type: z.literal("github_repository"),
    url: z.string(),
    mount_path: z.string(),
    checkout: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("branch"), name: z.string() }),
        z.object({ type: z.literal("commit"), sha: z.string() }),
      ])
      .nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  }),
  z.object({
    type: z.literal("memory_store"),
    memory_store_id: z.string(),
    access: z.enum(["read_only", "read_write"]),
    instructions: z.string().nullable(),
    description: z.string(),
    mount_path: z.string(),
    name: z.string(),
  }),
]);

/** internal/domain/outcome.go:OutcomeEvaluation. */
export const OutcomeEvaluationSchema = z.object({
  type: z.literal("outcome_evaluation"),
  outcome_id: z.string(),
  description: z.string(),
  explanation: z.string(),
  iteration: z.number().int().nonnegative(),
  result: z.enum([
    "pending",
    "running",
    "evaluating",
    "satisfied",
    "max_iterations_reached",
    "failed",
    "interrupted",
  ]),
  completed_at: z.string().nullable(),
});

export const SessionSchema = z.object({
  id: z.string(),
  type: z.literal("session"),
  agent: SessionAgentSchema,
  environment_id: z.string(),
  status: SessionStatusSchema,
  title: z.string(),
  metadata: z.record(z.string(), z.string()),
  usage: SessionUsageSchema,
  budget: z
    .object({ type: z.literal("limit"), max_list_cost: MonetaryAmountSchema })
    .nullish(),
  // sessions.go:35-38 — float64, non-pointer; zeros in v1.
  stats: z.object({
    active_seconds: z.number(),
    duration_seconds: z.number(),
  }),
  outcome_evaluations: z.array(OutcomeEvaluationSchema),
  resources: z.array(SessionResourceSchema),
  vault_ids: z.array(z.string()),
  deployment_id: z.string().nullable(), // set only by a deployment fire
  created_at: z.string(),
  updated_at: z.string(),
  archived_at: z.string().nullable(),
});

// ---- deployments (internal/domain/deployment.go, internal/api/deployments.go)

export const AgentReferenceSchema = z.object({
  type: z.literal("agent"),
  id: z.string(),
  version: z.number(),
});

export const DeploymentResourceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("file"),
    file_id: z.string(),
    mount_path: z.string().optional(),
  }),
  z.object({
    type: z.literal("github_repository"),
    url: z.string(),
    checkout: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("branch"), name: z.string() }),
        z.object({ type: z.literal("commit"), sha: z.string() }),
      ])
      .optional(),
    mount_path: z.string().optional(),
  }),
  z.object({
    type: z.literal("memory_store"),
    memory_store_id: z.string(),
    access: z.enum(["read_only", "read_write"]).optional(),
    instructions: z.string().nullable().optional(),
  }),
]);

export const DeploymentScheduleSchema = z.object({
  type: z.literal("cron"),
  expression: z.string(),
  timezone: z.string(),
  last_run_at: z.string().nullable(),
  upcoming_runs_at: z.array(z.string()),
});

export const DeploymentPausedReasonSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("manual") }),
  z.object({
    type: z.literal("error"),
    error: z.object({ type: z.string() }),
  }),
]);

export const DeploymentSchema = z.object({
  id: z.string(),
  type: z.literal("deployment"),
  name: z.string(),
  description: z.string().nullable(),
  agent: AgentReferenceSchema,
  environment_id: z.string(),
  vault_ids: z.array(z.string()),
  initial_events: z.array(z.unknown()),
  resources: z.array(DeploymentResourceSchema),
  metadata: z.record(z.string(), z.string()),
  schedule: DeploymentScheduleSchema.nullable(),
  status: z.enum(["active", "paused"]),
  paused_reason: DeploymentPausedReasonSchema.nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  archived_at: z.string().nullable(),
});

export const DeploymentRunSchema = z.object({
  id: z.string(),
  type: z.literal("deployment_run"),
  deployment_id: z.string(),
  trigger_context: z.discriminatedUnion("type", [
    z.object({ type: z.literal("manual") }),
    z.object({ type: z.literal("schedule"), scheduled_at: z.string() }),
  ]),
  session_id: z.string().nullable(),
  error: z.object({ type: z.string(), message: z.string() }).nullable(),
  agent: AgentReferenceSchema,
  created_at: z.string(),
});

// ---- dreams (internal/api/dreams.go:dreamJSON)

export const DreamInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("memory_store"), memory_store_id: z.string() }),
  z.object({ type: z.literal("sessions"), session_ids: z.array(z.string()) }),
]);

export const DreamOutputSchema = z.object({
  type: z.literal("memory_store"),
  memory_store_id: z.string(),
});

export const DreamOutputBehaviorSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("create_new") }),
  z.object({
    type: z.literal("update_existing"),
    memory_store_id: z.string(),
  }),
]);

export const DreamStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "canceled",
]);

export const DreamSchema = z.object({
  id: z.string(),
  type: z.literal("dream"),
  status: DreamStatusSchema,
  inputs: z.array(DreamInputSchema),
  outputs: z.array(DreamOutputSchema),
  model: ModelRefSchema,
  instructions: z.string().nullable(),
  output_behavior: DreamOutputBehaviorSchema,
  session_id: z.string().nullable(),
  created_at: z.string(),
  ended_at: z.string().nullable(),
  archived_at: z.string().nullable(),
  usage: z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    cache_read_input_tokens: z.number(),
    cache_creation_input_tokens: z.number(),
  }),
  error: z.object({ type: z.string(), message: z.string() }).nullable(),
});

// ---- memory stores (internal/api/memorystores.go, memories.go,
//      memoryversions.go)

export const MemoryStoreSchema = z.object({
  id: z.string(),
  type: z.literal("memory_store"),
  name: z.string(),
  description: z.string(),
  metadata: z.record(z.string(), z.string()),
  created_at: z.string(),
  updated_at: z.string(),
  // Optional and nullable in the spec. The reference omits the key until the
  // store is archived (recorded 2026-09-02, platform#817); earlier platform
  // releases render null.
  archived_at: z.string().nullish(),
});

export const MemorySchema = z.object({
  id: z.string(),
  type: z.literal("memory"),
  memory_store_id: z.string(),
  path: z.string(),
  content: z.string().nullable(),
  content_size_bytes: z.number(),
  content_sha256: z.string(),
  memory_version_id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const MemoryPrefixSchema = z.object({
  type: z.literal("memory_prefix"),
  path: z.string(),
});

export const MemoryActorSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session_actor"), session_id: z.string() }),
  z.object({ type: z.literal("api_actor"), api_key_id: z.string() }),
  z.object({ type: z.literal("user_actor"), user_id: z.string() }),
  z.object({
    type: z.literal("service_account_actor"),
    service_account_id: z.string(),
  }),
]);

export const MemoryVersionSchema = z.object({
  id: z.string(),
  type: z.literal("memory_version"),
  memory_store_id: z.string(),
  memory_id: z.string(),
  operation: z.enum(["created", "modified", "deleted"]),
  path: z.string().nullable(),
  content: z.string().nullable(),
  content_size_bytes: z.number().nullable(),
  content_sha256: z.string().nullable(),
  created_by: MemoryActorSchema.nullable(),
  created_at: z.string(),
  redacted_at: z.string().nullable(),
  redacted_by: MemoryActorSchema.nullable(),
});

// ---- session events (internal/api/events.go:754-773)

/** internal/domain/event.go:109-111. */
export const StopReasonSchema = z.object({
  type: z.enum([
    "end_turn",
    "requires_action",
    "retries_exhausted",
    "budget_reached",
  ]),
  event_ids: z.array(z.string()).optional(), // only on requires_action
});

/** internal/events/span_test.go:89-93 — `speed` is *string (nullable). */
export const ModelUsageSchema = z.object({
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_creation_input_tokens: z.number(),
  cache_read_input_tokens: z.number(),
  speed: z.string().nullable(),
});

export const ContentBlockSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
});

/**
 * Wire event: the stored payload's flat fields merged with exactly three
 * envelope keys (id, type, processed_at). Payload keys vary per type; the
 * ones the console reads are typed here, the rest stay index-accessible —
 * the one shape whose index signature is deliberate.
 *
 * `processed_at` is nullable: the platform echoes inbound events with a null
 * stamp and settles it later. The reference SDK types it non-null; ours is the
 * correct one (docs/wire-divergences.md).
 */
export const SessionEventSchema = z.looseObject({
  id: z.string(),
  type: z.string(), // "{domain}.{action}"
  processed_at: z.string().nullable(),
  // events/inbound.go:normalizeUserMessage preserves plain strings verbatim.
  content: z
    .union([z.array(ContentBlockSchema), z.string()])
    .nullable()
    .optional(),
  name: z.string().optional(), // agent.tool_use
  // `.optional()` is load-bearing: a bare z.unknown() infers a *required* key.
  input: z.unknown().optional(), // agent.tool_use
  // internal/domain/agent.go:49-51.
  evaluated_permission: z.enum(["allow", "ask", "deny"]).optional(),
  tool_use_id: z.string().optional(),
  // internal/executor/mcpexec.go:mcpResultEvent — the MCP result correlation key.
  mcp_tool_use_id: z.string().optional(),
  custom_tool_use_id: z.string().optional(),
  is_error: z.boolean().nullable().optional(),
  // Tool confirmations and outcome evaluation ends share this flat key.
  result: z
    .enum([
      "allow",
      "deny",
      "satisfied",
      "needs_revision",
      "failed",
      "max_iterations_reached",
      "interrupted",
    ])
    .optional(),
  deny_message: z.string().nullable().optional(),
  stop_reason: StopReasonSchema.optional(),
  model_usage: ModelUsageSchema.optional(), // span.model_request_end
  error: z
    .object({
      type: z.string(),
      message: z.string(),
      retry_status: z.object({ type: z.string() }).optional(),
    })
    .optional(),
  session_thread_id: z.string().nullable().optional(),
  agent_name: z.string().optional(),
  // user.define_outcome and span.outcome_evaluation_*.
  outcome_id: z.string().optional(),
  description: z.string().optional(),
  rubric: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("text"), content: z.string() }),
      z.object({ type: z.literal("file"), file_id: z.string() }),
    ])
    .optional(),
  max_iterations: z.number().int().optional(),
  iteration: z.number().int().nonnegative().optional(),
  explanation: z.string().optional(),
  outcome_evaluation_start_id: z.string().optional(),
  usage: z.union([SessionUsageSchema, ModelUsageSchema]).optional(),
});

/** internal/api/threads.go:28-46 — a primary or child session thread. */
export const SessionThreadSchema = z.object({
  id: z.string(),
  type: z.literal("session_thread"),
  session_id: z.string(),
  parent_thread_id: z.string().nullable(),
  agent: SessionThreadAgentSchema,
  status: SessionStatusSchema,
  // Required but nullable in the spec (anthropic-sdk-go v1.70.1): usage is
  // null until the thread's first idle transition, stats until its first
  // status transition. The platform keys both on the first status transition,
  // as the recordings show (platform#674 part 3).
  usage: SessionUsageSchema.nullable(),
  stats: z
    .object({
      active_seconds: z.number(),
      duration_seconds: z.number(),
      startup_seconds: z.number(),
    })
    .nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  archived_at: z.string().nullable(),
});

// ---- vaults + credentials (internal/api/vaults.go, vaultcredentials.go,
//      vaultcredauth.go — auth renders secret-free by construction)

export const VaultSchema = z.object({
  id: z.string(),
  type: z.literal("vault"),
  display_name: z.string(),
  metadata: z.record(z.string(), z.string()),
  created_at: z.string(),
  updated_at: z.string(),
  archived_at: z.string().nullable(),
});

/** internal/api/vaultcredauth.go:66-68 pins the three auth types. */
export const CredentialAuthSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mcp_oauth"),
    mcp_server_url: z.string(),
    expires_at: z.string().nullable(),
    refresh: z
      .object({
        client_id: z.string(),
        token_endpoint: z.string(),
        // vaultcredauth.go:216,232 pins the three values.
        token_endpoint_auth: z.object({
          type: z.enum(["none", "client_secret_basic", "client_secret_post"]),
        }),
        resource: z.string().nullable(),
        scope: z.string().nullable(),
      })
      .nullable(),
  }),
  z.object({ type: z.literal("static_bearer"), mcp_server_url: z.string() }),
  z.object({
    type: z.literal("environment_variable"),
    secret_name: z.string(),
    // vaultcredauth.go:335-367 — no allow_* flags on the credential form.
    networking: z.discriminatedUnion("type", [
      z.object({ type: z.literal("unrestricted") }),
      z.object({
        type: z.literal("limited"),
        allowed_hosts: z.array(z.string()),
      }),
    ]),
    injection_location: z.object({ body: z.boolean(), header: z.boolean() }),
  }),
]);

export const VaultCredentialSchema = z.object({
  id: z.string(),
  type: z.literal("vault_credential"),
  vault_id: z.string(),
  display_name: z.string().nullable(), // vaultcredentials.go:25 — *string, no omitempty
  auth: CredentialAuthSchema,
  metadata: z.record(z.string(), z.string()),
  created_at: z.string(),
  updated_at: z.string(),
  archived_at: z.string().nullable(),
});

// ---- GA skills (internal/api/skills.go skillJSON / skillVersionJSON)

export const SkillSchema = z.object({
  id: z.string(), // skill_… or a catalog short name like "xlsx"
  type: z.literal("skill"),
  display_name: z.string(),
  latest_version_id: z.string(), // GA version row ID; legacy zero-version rows may be empty
  source: z.object({ type: z.string() }), // internal/api/skills.go skillSourceJSON
  created_at: z.string(),
  updated_at: z.string(),
});

export const SkillVersionSchema = z.object({
  id: z.string(),
  type: z.literal("skill_version"),
  skill_id: z.string(),
  name: z.string(),
  description: z.string(),
  created_at: z.string(),
});

// ---- files (internal/api/files.go:fileJSON / renderFile)

export const PlatformFileSchema = z.object({
  id: z.string(),
  type: z.literal("file"),
  filename: z.string(),
  mime_type: z.string(),
  size_bytes: z.number(),
  downloadable: z.boolean(),
  // fileJSON always carries expires_at; renderFile omits an unscoped upload.
  expires_at: z.string().nullable(),
  scope: z.object({ id: z.string(), type: z.literal("session") }).optional(),
  created_at: z.string(),
});

// ---- environment keys, the console API (internal/api/consoleapi.go)
//
// This is the off-wire console namespace, not `/v1`: paths and field names are
// mirrored segment-for-segment from the reference console's private API
// (consoleapi.go:39-48). It is reached through the console's own
// `/api/oauth/...` passthrough.

/**
 * consoleapi.go:83-89 — a key as the listing renders it. `expires_at` is
 * nullable: a key minted before the platform's migration 0021 has none and
 * never expires. The secret is never in this shape.
 */
export const EnvironmentKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
});

/** consoleapi.go:99-104 — the offset block this dialect pages with. */
export const PaginationSchema = z.object({
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
  has_more: z.boolean(),
});

/** consoleapi.go:92-97 — `data` plus the offset block, not a keyset cursor. */
export const EnvironmentKeyPageSchema = z.object({
  data: z.array(EnvironmentKeySchema),
  pagination: PaginationSchema,
});

/**
 * consoleapi.go:74-79 — the issuance response: an RFC 6749 token response
 * carrying **no id, name or timestamps**, so a caller that wants the new row
 * re-reads the list. `access_token` is the only time the secret exists outside
 * the platform's hash of it.
 */
export const EnvironmentKeyIssuedSchema = z.object({
  access_token: z.string(),
  expires_in: z.number(),
});

// ---- management keys, the other console namespace (consoleapikeys.go)
//
// A second dialect on a second prefix (`/api/console/`), mirrored from the
// reference the same way — and deliberately *not* made to match the
// environment-key shapes above. The reference runs two dialects on two
// surfaces: environment keys answer issuance with an RFC 6749 token response,
// management keys answer with the whole resource plus one extra field.

/**
 * consoleapikeys.go — the creator, not the owner. Owned keys use user/id;
 * historical unowned rows retain principal/api_key. Preset keys have no creator.
 */
export const KeyActorSchema = z.object({
  id: z.string(),
  type: z.string(),
});

export const ApiKeyOwnerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user_actor"), user_id: z.string() }),
  z.object({
    type: z.literal("service_account_actor"),
    service_account_id: z.string(),
  }),
]);

/**
 * consoleapikeys.go — create/update metadata. The workspace remains a null
 * tenancy seam. Ownership is separate from audit creator and list permission.
 *
 * `status` is a plain string rather than an enum on purpose: `expired` is
 * *derived* from `expires_at` by the platform and is not settable, so the set a
 * caller may send and the set it may receive are different sets. Narrowing the
 * read shape to today's four would also turn a platform that grows a fifth into
 * a parse failure across the whole page — the console renders what it is told.
 */
export const ApiKeySchema = z.object({
  id: z.string(),
  type: z.string(),
  name: z.string(),
  workspace_id: z.string().nullable(),
  created_at: z.string(),
  created_by: KeyActorSchema.nullable(),
  partial_key_hint: z.string(),
  status: z.string(),
  expires_at: z.string().nullable(),
  principal: ApiKeyOwnerSchema.nullable(),
});

/**
 * consoleapikeys.go — the create response: the whole resource with `raw_key`
 * appended. The only time the secret exists outside the platform's hash of it,
 * which is why the surface that renders it renders it exactly once.
 */
export const ApiKeyIssuedSchema = ApiKeySchema.extend({
  raw_key: z.string(),
});

/**
 * The listing is a **bare array** — no envelope, no paging. That is the third
 * list shape this console parses, and it is what the reference's own console
 * list returns; the `/v1` keyset envelope and files' classic envelope both stay
 * where they belong.
 */
// Old unowned servers omit the hint. Owned rows without it fail closed in UI.
export const ApiKeyListItemSchema = ApiKeySchema.extend({
  can_manage: z.boolean().optional(),
});
export const ApiKeyListSchema = z.array(ApiKeyListItemSchema);

// ---- the model gateway's admin API (internal/modelgateway/admin/), plan 10
//
// A server of its own (`cmd/modelgateway`), reached through `/admin/v1/`.
// Lists render `{data}` (admin.go listView) with `[]`, never null; the ledger
// adds `has_more`. Ids are `gwprov_`/`gwcred_`/`gwdep_`; an alias is keyed by
// its name. Usage rows name an alias and a deployment by value, so a row
// outlives the configuration it was routed by.

/** profile/profile.go Protocol — the wire protocols a vendor speaks. */
export const GatewayProtocolSchema = z.enum(["anthropic", "openai", "gemini"]);

/** store/store.go Kind — fixed on a deployment and on an alias at creation. */
export const GatewayKindSchema = z.enum(["chat", "embedding", "rerank"]);

/** profile/profile.go Host — `region` is omitted for a single-region vendor. */
export const GatewayHostSchema = z.object({
  protocol: GatewayProtocolSchema,
  region: z.enum(["cn", "international"]).optional(),
  base_url: z.string(),
});

/** providers.go profileView — a vendor the gateway knows, compiled in. */
export const GatewayProfileSchema = z.object({
  type: z.literal("profile"),
  name: z.string(),
  display_name: z.string(),
  protocols: z.array(GatewayProtocolSchema),
  hosts: z.array(GatewayHostSchema),
});

/**
 * providers.go providerView — `endpoints` holds one base URL per protocol the
 * provider serves, fixed at creation. `stall_timeout_ms` null is the default.
 */
export const GatewayProviderSchema = z.object({
  type: z.literal("provider"),
  id: z.string(),
  name: z.string(),
  profile: z.string(),
  endpoints: z.partialRecord(GatewayProtocolSchema, z.string()),
  headers: z.record(z.string(), z.string()),
  stall_timeout_ms: z.number().nullable(),
  propagate_trace: z.boolean(),
  enabled: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

/**
 * providers.go credentialView — everything but the key. `last_four` is empty
 * for a key shorter than 12 characters. `protocols` is never empty: a key
 * created without it is stored with every protocol the provider has an
 * endpoint for (store/credentials.go credentialProtocols).
 */
export const GatewayCredentialSchema = z.object({
  type: z.literal("credential"),
  id: z.string(),
  provider_id: z.string(),
  kind: z.string(),
  last_four: z.string(),
  protocols: z.array(GatewayProtocolSchema),
  weight: z.number(),
  enabled: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** store/store.go Capabilities — the token limits are omitted when zero. */
export const GatewayCapabilitiesSchema = z.object({
  tools: z.boolean(),
  thinking: z.boolean(),
  vision: z.boolean(),
  max_input_tokens: z.number().optional(),
  max_tokens: z.number().optional(),
});

/** deployments.go pricesJSON — per million tokens; null is unpriced. */
export const GatewayPricesSchema = z.object({
  input: z.number().nullable(),
  output: z.number().nullable(),
  cache_write: z.number().nullable(),
  cache_read: z.number().nullable(),
});

/** deployments.go deploymentView — the console calls it an "upstream model". */
export const GatewayDeploymentSchema = z.object({
  type: z.literal("deployment"),
  id: z.string(),
  provider_id: z.string(),
  upstream_model: z.string(),
  kind: GatewayKindSchema,
  display_name: z.string(),
  capabilities: GatewayCapabilitiesSchema,
  prices: GatewayPricesSchema,
  price_currency: z.string().optional(),
  price_note: z.string().optional(),
  enabled: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** aliases.go targetView — a lower priority is tried first. */
export const GatewayTargetSchema = z.object({
  deployment_id: z.string(),
  priority: z.number(),
  weight: z.number(),
});

/** aliases.go aliasView — the console calls it a "model". */
export const GatewayAliasSchema = z.object({
  type: z.literal("alias"),
  name: z.string(),
  display_name: z.string(),
  kind: GatewayKindSchema,
  targets: z.array(GatewayTargetSchema),
  created_at: z.string(),
  updated_at: z.string(),
});

/** Private admin/model_limits.go modelLimitView; null means no limit. */
export const GatewayModelLimitSchema = z.object({
  model: z.string(),
  requests_per_minute: z.number().nullable(),
  input_tokens_per_minute: z.number().nullable(),
  output_tokens_per_minute: z.number().nullable(),
});

/** usage.go dailyUsageView — one UTC day per principal (or legacy key), alias and deployment. */
export const GatewayDailyUsageSchema = z.object({
  day: z.string(),
  api_key_id: z.string(),
  principal_id: z.string().nullish(),
  alias: z.string(),
  deployment_id: z.string(),
  requests: z.number(),
  errors: z.number(),
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_write_tokens: z.number(),
  cache_read_tokens: z.number(),
  cost: z.number(),
});

/**
 * usage.go usageView — one request. A count is null when the upstream
 * reported none; a session, error or time to first token the request did not
 * have is null. `endpoint` is the route's (store/usage.go).
 */
export const GatewayUsageRowSchema = z.object({
  id: z.number(),
  request_id: z.string(),
  created_at: z.string(),
  api_key_id: z.string(),
  principal_id: z.string().nullish(),
  model: z.string(),
  alias: z.string(),
  deployment_id: z.string(),
  credential_id: z.string(),
  session_id: z.string().nullable(),
  protocol: z.string(),
  endpoint: z.string(),
  status: z.number(),
  error_type: z.string().nullable(),
  input_tokens: z.number().nullable(),
  output_tokens: z.number().nullable(),
  cache_write_tokens: z.number().nullable(),
  cache_read_tokens: z.number().nullable(),
  cost: z.number().nullable(),
  latency_ms: z.number(),
  ttft_ms: z.number().nullable(),
});

/** usage.go usagePage — newest first; the next page is `before` the last id. */
export const GatewayUsagePageSchema = z.object({
  data: z.array(GatewayUsageRowSchema),
  has_more: z.boolean(),
});

// ---- inferred types (re-exported by ./types, which is what consumers import)

export type ModelRef = z.infer<typeof ModelRefSchema>;
export type SkillRef = z.infer<typeof SkillRefSchema>;
export type AgentRosterRef = z.infer<typeof AgentRosterRefSchema>;
export type AgentMultiagent = z.infer<typeof AgentMultiagentSchema>;
export type Agent = z.infer<typeof AgentSchema>;
export type Networking = z.infer<typeof NetworkingSchema>;
export type Packages = z.infer<typeof PackagesSchema>;
export type EnvironmentConfig = z.infer<typeof EnvironmentConfigSchema>;
export type Environment = z.infer<typeof EnvironmentSchema>;
export type SessionStatus = z.infer<typeof SessionStatusSchema>;
export type SessionUsage = z.infer<typeof SessionUsageSchema>;
export type SessionAgent = z.infer<typeof SessionAgentSchema>;
export type SessionThreadAgent = z.infer<typeof SessionThreadAgentSchema>;
export type SessionMultiagent = z.infer<typeof SessionMultiagentSchema>;
export type SessionResource = z.infer<typeof SessionResourceSchema>;
export type OutcomeEvaluation = z.infer<typeof OutcomeEvaluationSchema>;
export type Session = z.infer<typeof SessionSchema>;
export type AgentReference = z.infer<typeof AgentReferenceSchema>;
export type DeploymentResource = z.infer<typeof DeploymentResourceSchema>;
export type DeploymentSchedule = z.infer<typeof DeploymentScheduleSchema>;
export type DeploymentPausedReason = z.infer<
  typeof DeploymentPausedReasonSchema
>;
export type Deployment = z.infer<typeof DeploymentSchema>;
export type DeploymentRun = z.infer<typeof DeploymentRunSchema>;
export type Dream = z.infer<typeof DreamSchema>;
export type DreamInput = z.infer<typeof DreamInputSchema>;
export type DreamOutput = z.infer<typeof DreamOutputSchema>;
export type DreamOutputBehavior = z.infer<typeof DreamOutputBehaviorSchema>;
export type DreamStatus = z.infer<typeof DreamStatusSchema>;
export type MemoryStore = z.infer<typeof MemoryStoreSchema>;
export type Memory = z.infer<typeof MemorySchema>;
export type MemoryPrefix = z.infer<typeof MemoryPrefixSchema>;
export type MemoryListItem = Memory | MemoryPrefix;
export type MemoryActor = z.infer<typeof MemoryActorSchema>;
export type MemoryVersion = z.infer<typeof MemoryVersionSchema>;
export type SessionThread = z.infer<typeof SessionThreadSchema>;
export type StopReason = z.infer<typeof StopReasonSchema>;
export type ModelUsage = z.infer<typeof ModelUsageSchema>;
export type ContentBlock = z.infer<typeof ContentBlockSchema>;
export type SessionEvent = z.infer<typeof SessionEventSchema>;
export type Vault = z.infer<typeof VaultSchema>;
export type CredentialAuth = z.infer<typeof CredentialAuthSchema>;
export type VaultCredential = z.infer<typeof VaultCredentialSchema>;
export type Skill = z.infer<typeof SkillSchema>;
export type SkillVersion = z.infer<typeof SkillVersionSchema>;
export type PlatformFile = z.infer<typeof PlatformFileSchema>;
export type EnvironmentKey = z.infer<typeof EnvironmentKeySchema>;
export type EnvironmentKeyPage = z.infer<typeof EnvironmentKeyPageSchema>;
export type EnvironmentKeyIssued = z.infer<typeof EnvironmentKeyIssuedSchema>;
export type KeyActor = z.infer<typeof KeyActorSchema>;
export type ApiKey = z.infer<typeof ApiKeySchema>;
export type ApiKeyListItem = z.infer<typeof ApiKeyListItemSchema>;
export type ApiKeyIssued = z.infer<typeof ApiKeyIssuedSchema>;
export type GatewayProtocol = z.infer<typeof GatewayProtocolSchema>;
export type GatewayKind = z.infer<typeof GatewayKindSchema>;
export type GatewayProfile = z.infer<typeof GatewayProfileSchema>;
export type GatewayProvider = z.infer<typeof GatewayProviderSchema>;
export type GatewayCredential = z.infer<typeof GatewayCredentialSchema>;
export type GatewayDeployment = z.infer<typeof GatewayDeploymentSchema>;
export type GatewayAlias = z.infer<typeof GatewayAliasSchema>;
export type GatewayDailyUsage = z.infer<typeof GatewayDailyUsageSchema>;
export type GatewayModelLimit = z.infer<typeof GatewayModelLimitSchema>;
export type GatewayUsageRow = z.infer<typeof GatewayUsageRowSchema>;
export type GatewayUsagePage = z.infer<typeof GatewayUsagePageSchema>;
