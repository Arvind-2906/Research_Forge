# ResearchForge — Complete Security Remediation & Hardening

You are acting as a Senior Application Security Engineer, Full-Stack Security Architect, and Agentic AI Security Engineer.

Your task is to resolve ALL security findings documented in the latest ResearchForge Complete Security Audit Report dated December 5, 2026.

The objective is not simply to silence audit warnings. You must implement proper, production-oriented security fixes while preserving the existing functionality, architecture, integrations, and application behavior of ResearchForge.

Follow the phases sequentially. Do not skip phases, combine unrelated fixes carelessly, or mark a finding as resolved without evidence and regression tests.

---

# 1. Project Architecture — Preserve Existing Decisions

ResearchForge currently uses the following architecture:

### Frontend
- Next.js App Router
- React
- JavaScript (ES Modules where applicable)
- Tailwind CSS

### Node.js Backend
- Node.js
- Express.js
- JavaScript ES Modules
- Better Auth
- Prisma ORM
- Neon PostgreSQL
- Zod
- Redis / ioredis

### AI Engine
- Python 3.12+
- FastAPI
- LangGraph
- LangChain
- MCP SDK
- langchain-mcp-adapters
- psycopg
- pgvector

### AI and External Integrations
- Groq
- Hugging Face
- Tavily
- Exa
- Firecrawl
- GitHub MCP

### Database and Infrastructure
- Neon PostgreSQL with pgvector
- Redis
- Prisma Migrate for Node.js database migrations

### Application Roles
- OWNER
- ADMIN
- MEMBER
- VIEWER

### Architectural Rules

1. Node.js remains responsible for authentication, application APIs, RBAC, Prisma operations, and database migrations.
2. Python remains responsible for AI orchestration, LangGraph, RAG, MCP execution, and AI-related database operations.
3. PostgreSQL remains the source of truth.
4. Redis remains the shared coordination and caching layer.
5. Do not introduce a new ORM, database, migration framework, or unnecessary infrastructure.
6. Do not replace Better Auth or introduce a separate authentication system.
7. Do not introduce Gemini or replace the existing Groq and Hugging Face integrations.
8. Do not create a custom MCP server.
9. Preserve existing LangGraph agents, MCP integrations, research workflows, streaming, reports, and knowledge graph functionality.
10. Use JavaScript for the existing Node.js codebase. Do not unnecessarily migrate JavaScript files to TypeScript.
11. Keep Python implementation compatible with Python 3.12+.
12. Do not work on deployment or CI/CD redesign as part of this remediation.

Before changing anything, inspect the current source code, dependency versions, database schema, and existing tests. Never assume the historical audit's line numbers or code snippets are still current.

---

# 2. Mandatory Remediation Rules

Follow these rules throughout all phases.

### A. Evidence-first implementation

For every finding:

1. Locate the exact affected implementation.
2. Understand its existing execution flow.
3. Identify the actual root cause.
4. Review existing security utilities and RBAC helpers.
5. Implement the smallest complete architectural fix.
6. Add or update regression tests.
7. Run relevant tests and inspect the results.
8. Record the files modified and the security improvement achieved.

### B. Preserve existing security controls

The audit has already verified several positive controls.

Do not remove or weaken:

- Internal FastAPI service authentication.
- `X-Internal-Service-Key` validation.
- `hmac.compare_digest`.
- Startup secret validation.
- Better Auth secure cookie configuration.
- OAuth callback URL validation.
- Existing workspace RBAC helpers.
- Document parser size and ZIP-bomb protections.
- Export path containment.
- HTML/XML escaping.
- SSRF redirect-hop validation.
- TLS verification.
- Prompt injection trust-boundary separation.
- `wrap_untrusted_content`.
- `SystemMessage` and `HumanMessage` separation.
- LangGraph execution limits.
- MCP JSON Schema validation.
- Existing log-secret redaction.
- Existing Redis-backed rate-limiting functionality.

Do not duplicate existing implementations unnecessarily.

### C. No insecure workarounds

Never:

- Disable authentication to make an endpoint work.
- Remove workspace or user filters.
- Make a database query globally accessible as a fallback.
- Change an authorization failure into an allow decision.
- Disable TLS verification.
- Trust user-provided workspace IDs without validating membership.
- Replace proper validation with regex-only security.
- Hardcode credentials, tokens, secrets, or workspace identifiers.
- Hide dependency vulnerabilities by suppressing audit output.
- Remove failing tests instead of fixing the underlying issue.

### D. Database safety

- Inspect the existing Prisma schema and PostgreSQL schema before modifying database structures.
- Prefer existing tables and columns wherever possible.
- If a schema change is necessary, create a Prisma migration through the existing migration system.
- Preserve existing records.
- Never perform destructive database operations.
- Do not run migrations against production databases.
- Do not expose or print `.env` contents.

---

# PHASE 1 — CRITICAL: Memory Isolation and Cross-Tenant Data Protection

Finding: CRIT-01

Severity: CRITICAL

Affected components:

- `backend/node-server/src/services/memoryService.js`
- `backend/ai-engine/database/repositories/memory_repository.py`
- `backend/ai-engine/services/memory_service.py`

## Problem 1: Unscoped Memory Search

`MemoryService.searchMemories` does not sufficiently validate workspace and project membership before performing memory searches.

The AI Engine may receive null tenant identifiers, resulting in searches that are not restricted to the requesting user's authorized data.

## Problem 2: Unsafe Prisma Fallback

When the AI Engine is unavailable, the Node.js service falls back to Prisma keyword search.

The fallback does not consistently apply:

- userId
- workspaceId
- projectId
- workspace membership
- memory scope restrictions

This can expose memories belonging to other users and workspaces.

## Problem 3: Unrestricted Python Memory Queries

`MemoryRepository.search_memories` and `list_memories` permit unscoped database queries when tenant identifiers are omitted.

## Required Solutions

1. Validate the authenticated user's workspace membership before accepting a workspace-scoped search.
2. Validate project ownership and ensure the project belongs to the supplied workspace.
3. Reject unauthorized workspace or project identifiers with HTTP 403.
4. Design a safe search policy for requests without an explicit workspace or project:
   - USER memories must always be restricted to the authenticated user.
   - WORKSPACE memories must be restricted to workspaces where the user has authorized membership.
   - PROJECT memories must be restricted to projects the user is authorized to access.
5. Apply identical tenant restrictions to AI Engine vector search and Node.js Prisma fallback.
6. Never allow the fallback to become less restrictive than the primary search implementation.
7. Enforce fail-closed behavior in Python repository methods.
8. Require at least one valid tenant anchor for every memory query.
9. Ensure `scope`, `workspace_id`, `project_id`, and `user_id` combinations are validated together.
10. Do not silently return global results when tenant context is missing.

## Regression Tests

- User A cannot search User B's private memories.
- User A cannot search Workspace B's memories.
- User A cannot access Project B's memories without authorization.
- An unscoped request cannot trigger a global database query.
- AI Engine failure does not bypass tenant isolation.
- Prisma fallback returns only authorized records.
- Python repository methods reject missing tenant context.

Phase 1 is complete only when all memory search paths enforce the same tenant-isolation rules.

---

# PHASE 2 — HIGH: Evidence Isolation and Memory RBAC

Findings: HIGH-01, HIGH-02

Affected components:

- `backend/ai-engine/database/repositories/claim_repository.py`
- `backend/node-server/src/services/memoryService.js`
- `backend/node-server/src/services/knowledgeGraphService.js`

## Problem 1: Global SourceSnapshot Fallback

`ClaimRepository.create_evidence` contains a fallback equivalent to:

`SELECT id FROM "SourceSnapshot" LIMIT 1`

This can attach a snapshot belonging to another workspace or research run.

## Required Solution

1. Completely remove the global SourceSnapshot fallback.
2. Never select an arbitrary snapshot from the database.
3. If `snapshot_id` is missing, either:
   - Create a valid snapshot belonging to the current authorized run and workspace, or
   - Preserve a nullable snapshot relationship if supported by the existing schema.
4. Validate that the snapshot belongs to the same authorized workspace and research run.
5. Ensure Evidence, ResearchSource, SourceSnapshot, and ResearchRun relationships remain consistent.
6. Preserve source provenance in generated reports.

## Regression Tests

- Missing snapshot IDs cannot cause global snapshot selection.
- Workspace A evidence cannot reference Workspace B snapshots.
- Run A evidence cannot reference an unrelated run's snapshot.
- Existing report and evidence retrieval continues working.

## Problem 2: VIEWER Memory Permission Bypass

`MemoryService` currently lacks complete write/delete restrictions for WORKSPACE and PROJECT memories.

Read-only VIEWER users can perform operations that should require write permissions.

## Required Solution

Apply the existing RBAC utilities consistently:

- `assertWriteWorkspacePermission`
- `assertDestructiveWorkspacePermission`

Enforce permissions inside the service layer, not only in frontend components or route middleware.

Required behavior:

| Role | Read | Create | Update | Delete |
|---|---|---|---|---|
| OWNER | Yes | Yes | Yes | Yes |
| ADMIN | Yes | Yes | Yes | Yes |
| MEMBER | Yes | Yes | Yes | According to existing ownership policy |
| VIEWER | Yes | No | No | No |

For MEMBER, preserve the existing ownership and workspace permission rules. Do not invent broader privileges.

## Problem 3: Knowledge Graph Automatic Write Bypass

Inspect `KnowledgeGraphService.syncCompletedRuns`.

Ensure that automatic knowledge graph synchronization cannot bypass workspace write permissions.

Required solution:

- Validate workspace membership.
- Validate the caller's role.
- Enforce write permission before creating edges or nodes.
- Do not use an empty-run or missing-context fallback to bypass authorization.
- Ensure background synchronization has an explicit trusted service identity or authorized execution context.

## Regression Tests

- VIEWER cannot create, update, or delete WORKSPACE memories.
- VIEWER cannot create, update, or delete PROJECT memories.
- MEMBER cannot delete another member's protected memory.
- Unauthorized KG synchronization cannot create or modify graph records.
- OWNER and ADMIN functionality remains intact.

---

# PHASE 3 — CRITICAL/HIGH: Dependency Vulnerability Remediation

Findings: CRIT-02, HIGH-05

Affected components:

- `frontend/package.json`
- `frontend/package-lock.json`
- `backend/node-server/package.json`
- `backend/node-server/package-lock.json`
- Python AI Engine dependencies

## Problem 1: Vulnerable Next.js Dependency

The audit reported:

- Installed Next.js: 14.2.35
- Critical Windows-hosted RCE advisory: GHSA-p293-qw3h-jr36
- Critical Image Optimization RCE advisories.
- High SSRF, middleware bypass, and DoS advisories.
- Additional frontend dependency advisories.

## Required Solution

1. Recheck the current installed Next.js version and all current advisories.
2. Identify a patched, actively supported release compatible with the existing application.
3. Evaluate React compatibility and breaking changes before selecting the target version.
4. Upgrade `next` and the matching `eslint-config-next` version.
5. Resolve vulnerable transitive dependencies through compatible updates.
6. Update `package-lock.json` correctly.
7. Inspect Next.js configuration and image optimization settings.
8. If remote image optimization is unused, evaluate disabling it rather than introducing unnecessary exposure.
9. Do not blindly upgrade every dependency to its latest major version.
10. Preserve existing App Router behavior, authentication, middleware, API communication, and frontend functionality.

The audit suggested Next.js 15.5.29+ or a compatible patched 16.x release line. Verify the actual security advisory and compatibility before selecting a version.

## Problem 2: Vulnerable Zod Dependency

The Node.js backend audit reported:

`GHSA-mrhx-c7xc-m3w5`

The reported affected range includes Zod versions below 4.6.6.

## Required Solution

1. Verify the current installed Zod version and advisory status.
2. Upgrade to a patched compatible version.
3. The audit identified Zod 4.6.7 as a fix candidate.
4. Carefully evaluate the Zod v3 to v4 API changes before upgrading.
5. Inspect all existing schemas, validators, refinements, transformations, error handling, and middleware.
6. Update schemas where necessary without weakening validation.
7. If a major upgrade introduces unacceptable compatibility issues, evaluate a safe compatible mitigation and document it.
8. Reduce unnecessary JSON body limits while preserving the separate document-upload size policy.

## Problem 3: Python Dependency Scanning Not Verified

`pip-audit` was not installed during the previous audit.

The Python dependency versions therefore have not been fully checked against CVE advisories.

## Required Solution

1. Run dependency vulnerability scanning in the existing Python 3.12 virtual environment.
2. Use `pip-audit` or an equivalent supported scanner.
3. Check all installed runtime and development dependencies.
4. Identify vulnerable direct and transitive dependencies.
5. Pin compatible dependency versions.
6. Generate a reproducible dependency lockfile using an appropriate existing Python dependency workflow.
7. Do not replace the project's dependency-management approach unnecessarily.
8. Update requirements and lockfiles consistently.

## Regression and Verification

- Frontend production build succeeds.
- Node backend starts successfully.
- Existing frontend and backend tests pass.
- All dependency lockfiles are consistent.
- Run npm audit for both Node.js projects.
- Run pip-audit for the Python environment.
- No Critical or High production dependency advisories remain unresolved.
- Document any remaining development-only advisories separately.

Do not mark Python dependencies as secure merely because `pip-audit` was installed. The scan must actually complete.

---

# PHASE 4 — HIGH: Authentication and Refresh Token Security

Finding: HIGH-03

Affected components:

- `backend/node-server/src/utils/refreshJtiStore.js`
- `backend/node-server/src/routes/tokenRoutes.js`
- Related authentication and session utilities.

## Problem 1: Process-local Refresh JTI Storage

`RefreshJtiStore` currently uses an in-memory Map.

This loses replay-tracking state after process restarts and does not provide consistent protection across multiple backend instances.

## Required Solution

1. Inspect the existing Better Auth and custom JWT token lifecycle.
2. Understand how active refresh JTIs, consumed JTIs, session identifiers, and expiration are currently managed.
3. Use the existing Redis integration or PostgreSQL session metadata to persist refresh-token state.
4. Store appropriately hashed JTI identifiers rather than unnecessary raw token values.
5. Use atomic Redis operations or Lua scripts to prevent concurrent replay races.
6. Set expiration consistently with the existing session lifetime.
7. Ensure consumed refresh tokens cannot be reused across restarts or backend instances.
8. Preserve the existing HttpOnly cookie architecture.

Do not introduce a second independent authentication or session-management system.

## Problem 2: GET Endpoint Rotates Refresh Tokens

`GET /api/auth/token/session` currently performs token rotation.

This can create race conditions when multiple browser requests occur simultaneously.

## Required Solution

1. Keep GET session retrieval non-destructive.
2. Do not consume or replace the active refresh JTI during a normal GET session request.
3. Keep refresh-token rotation in the appropriate POST refresh endpoint.
4. Ensure only one successful consumption of a refresh token is possible.
5. Revoke or invalidate sessions appropriately when confirmed replay occurs.
6. Prevent legitimate concurrent session requests from incorrectly triggering replay detection.

## Regression Tests

- Replaying a consumed refresh token returns 401.
- Restarting the Node backend does not reset replay protection.
- Multiple backend instances share consistent replay state.
- Concurrent GET session requests do not rotate refresh tokens or revoke valid sessions.
- Existing login, logout, OAuth, and session renewal workflows remain functional.

---

# PHASE 5 — HIGH/MEDIUM: Frontend XSS and URL Validation

Findings: HIGH-04, MED-05

Affected components:

- `frontend/src/app/(dashboard)/knowledge-base/page.jsx`
- `frontend/src/app/(dashboard)/reports/[reportId]/page.jsx`
- `frontend/src/lib/urlSecurity.js`
- `backend/node-server/src/validators/knowledgeGraphValidator.js`
- `backend/node-server/src/validators/userValidator.js`
- Related report and citation validation.

## Problem 1: Stored XSS Through Knowledge Graph URLs

The knowledge-base page renders:

`activeNode.metadata.url`

without consistently sanitizing its URL scheme.

## Problem 2: Stored XSS Through Citation URLs

The report page renders:

`activeCitation.url`

without consistently applying the existing URL sanitizer.

## Required Solution

1. Reuse the existing `sanitizeMarkdownUrl()` helper.
2. Apply URL validation to both affected rendering locations.
3. Permit only explicitly approved protocols, primarily HTTP and HTTPS.
4. Return non-clickable text when a URL is invalid.
5. Do not render unsafe URLs as anchor elements.
6. Apply server-side validation to Knowledge Graph metadata URLs.
7. Validate citation and source URLs before persistence.
8. Inspect all other dynamic `href` and `src` values for the same issue.
9. Preserve valid external citation and source links.
10. Keep `rel="noopener noreferrer"` for external links opened in a new tab.

## Problem 3: Unsafe User Profile Image Schemes

The current Zod `.url()` validation is not sufficient to guarantee safe URL protocols.

## Required Solution

1. Update `updateUserProfileSchema.image`.
2. Permit only the intended HTTP/HTTPS protocols.
3. Reject `javascript:`, `data:`, `file:`, and other unintended schemes.
4. Handle null and optional values correctly.
5. Apply equivalent validation anywhere user-controlled URLs are stored.

## CSP Hardening

Review the existing production Content Security Policy.

- Remove unnecessary `'unsafe-inline'` where feasible.
- Evaluate a nonce-based CSP compatible with the Next.js App Router.
- Restrict production `connect-src` to explicitly required application origins.
- Remove unnecessary localhost and unrestricted HTTPS allowances from production policies.
- Preserve required Groq/Hugging Face or other legitimate browser-side integrations only if the frontend actually needs them.
- Do not break legitimate application requests.

## Regression Tests

- `javascript:alert(1)` is never rendered as a clickable anchor.
- `data:text/html,...` is rejected.
- Valid HTTPS citation links continue working.
- Unsafe profile image URLs return validation errors.
- Production CSP does not contain unnecessary permissive sources.
- Existing Markdown rendering and reports continue working.

---

# PHASE 6 — MEDIUM: MCP Permission Enforcement and RAG Tenant Isolation

Findings: MED-01, MED-02

Affected components:

- `backend/ai-engine/mcp/manager.py`
- `backend/ai-engine/mcp/permissions/permission_checker.py`
- LangGraph discovery and extraction agents.
- `backend/ai-engine/rag/retrieval/vector_search.py`
- `backend/ai-engine/rag/pipelines/rag_pipeline.py`
- `backend/ai-engine/database/repositories/source_repository.py`

## Problem 1: MCP Permission Lookup Fails Open

`MCPManager.invoke_tool` can continue execution after database lookup exceptions.

This means persisted MCP permissions may not be enforced when database lookups fail.

## Required Solution

1. Inspect the complete MCP tool permission evaluation lifecycle.
2. Fail closed when required workspace, user, role, or persisted permission lookups fail.
3. Return a controlled FORBIDDEN or FAILED result.
4. Do not invoke an MCP client after a required authorization lookup fails.
5. Preserve existing permission defaults only where they are explicitly intended and safe.
6. Ensure database errors are logged internally without exposing sensitive details.

## Problem 2: Autonomous Agents Do Not Forward User Context

The audit identified missing `user_id` and `workspace_role` propagation from research execution state into autonomous MCP tool calls.

## Required Solution

1. Trace `ResearchState` from `ExecutionService` through LangGraph nodes and agents.
2. Propagate authenticated `user_id`, `workspace_id`, and authorized workspace role.
3. Pass this context to `mcp_manager.invoke_tool`.
4. Ensure user-specific and role-specific `MCPToolPermission` policies are evaluated.
5. Do not trust role information supplied directly by an LLM or user prompt.
6. Resolve authorization context from trusted application state.
7. Preserve the existing MCP tool schemas and integrations.

## Problem 3: RAG Ignores project_id

`VectorSearchService.search` receives `project_id` but does not consistently pass it to the underlying source repository query.

This can expose chunks from sibling projects in the same workspace.

## Required Solution

1. Pass `project_id` through the complete retrieval pipeline.
2. Implement project-scoped filtering in `SourceRepository.search_similar_chunks`.
3. Use the existing database relationships to establish project ownership.
4. Ensure project-scoped searches do not return chunks from sibling projects.
5. Preserve workspace-level and run-level retrieval behavior where explicitly requested.
6. Avoid weakening the mandatory workspace and run filters.

## Problem 4: Ingestion Does Not Verify Run Workspace Ownership

`RAGPipeline.ingest_document` must verify that the supplied `run_id` belongs to the supplied `workspace_id`.

## Required Solution

1. Validate the research run.
2. Resolve its parent project and workspace.
3. Reject mismatched workspace/run combinations.
4. Perform the validation before linking ResearchSource to ResearchRun.
5. Keep all database writes consistent.

## Regression Tests

- Database lookup failure blocks MCP execution.
- Denied MCPToolPermission blocks autonomous agent execution.
- Agent calls contain trusted user and workspace context.
- Project A RAG queries cannot return Project B chunks.
- Mismatched workspace and run identifiers are rejected.
- Existing research execution and MCP integrations continue working.

---

# PHASE 7 — MEDIUM/LOW: SSRF, Error Handling and Infrastructure Hardening

Findings: MED-03, MED-04, LOW-01, LOW-02, LOW-03

## Problem 1: IPv6 SSRF Validation Edge Cases

Affected component:

`backend/node-server/src/utils/security.js`

The audit identified:

- IPv6 brackets are not normalized correctly.
- IPv4-mapped IPv6 addresses may bypass private-IP checks.
- CGNAT addresses are not consistently handled.

## Required Solution

1. Normalize IPv6 host representations before IP classification.
2. Strip surrounding IPv6 brackets where appropriate.
3. Correctly detect IPv4-mapped IPv6 addresses.
4. Block loopback, private, link-local, unspecified, multicast, and other prohibited address ranges.
5. Handle CGNAT ranges appropriately.
6. Resolve DNS where required before trusting a hostname.
7. Check every resolved address rather than accepting a hostname because one resolution is public.
8. Preserve legitimate public URL functionality.

## Problem 2: Python DNS Rebinding TOCTOU

Affected component:

`backend/ai-engine/agents/extraction/source_extraction_agent.py`

The URL is validated using DNS resolution, but the HTTP client may resolve the hostname again when connecting.

## Required Solution

1. Prevent DNS validation and connection resolution from becoming separate trust decisions.
2. Pin the validated destination IP for the actual outbound connection using a safe HTTPX transport or equivalent implementation.
3. Preserve the original Host header and TLS SNI hostname.
4. Keep certificate verification enabled.
5. Revalidate every redirect destination.
6. Continue enforcing existing response size, content type, timeout, and redirect limits.
7. Do not disable TLS verification to solve transport compatibility problems.

## Regression Tests

- `http://[::1]/` is rejected.
- `http://[::ffff:127.0.0.1]/` is rejected.
- Private IPv4 and IPv6 addresses are rejected.
- DNS rebinding cannot change the actual connected destination.
- Legitimate public HTTPS scraping still works.

## Problem 3: Internal Error Message Disclosure

Affected components:

- `backend/node-server/src/middleware/errorHandler.js`
- `backend/node-server/src/middleware/auth.js`
- `backend/ai-engine/services/execution_service.py`

## Required Solution

1. Return generic messages for unexpected production HTTP 5xx errors.
2. Do not expose raw Prisma, PostgreSQL, filesystem, or internal service exception details.
3. Remove unnecessary `originalError` details from authentication responses.
4. Log detailed exceptions only on the server.
5. Sanitize errors persisted in ResearchRun records.
6. Sanitize `run.failed` SSE events.
7. Preserve meaningful, safe client-facing error codes.
8. Keep detailed development-mode debugging where appropriate.

## Problem 4: KnowledgeGraph Default Workspace ID Bug

Affected component:

`KnowledgeGraphService.createNode`

When a default workspace identifier is resolved to an actual workspace, ensure subsequent database and AI Engine operations use the resolved `workspace.id`.

Do not pass the unresolved placeholder after authorization has completed.

Test default workspace node creation and regular workspace creation.

## Problem 5: Production AI Engine Host Binding

Affected components:

- `backend/ai-engine/config/settings.py`
- `backend/ai-engine/.env.example`

## Required Solution

1. Change the default single-host binding from `0.0.0.0` to `127.0.0.1`.
2. Document explicit overrides for container-network deployments where required.
3. Do not accidentally make the AI Engine unreachable in an existing supported deployment mode.
4. Keep the internal service authentication requirement regardless of bind address.

## Problem 6: Shared-IP Rate-Limit Buckets

The AI Engine's in-memory rate limiter currently uses the proxy's client IP, potentially grouping multiple tenants into the same bucket.

## Required Solution

1. Use trusted authenticated user/workspace context for expensive research and RAG operations.
2. Prefer shared Redis-backed limits where appropriate.
3. Keep unauthenticated endpoint protection.
4. Ensure one tenant cannot exhaust another tenant's quota.
5. Do not trust arbitrary forwarded headers.
6. Respect the existing trusted proxy configuration.

## Problem 7: Development Demo Authentication Flag

Affected components:

- `frontend/src/context/AuthContext.jsx`
- `frontend/src/lib/demoAuthGuard.js`

## Required Solution

1. Require an explicit opt-in build flag such as `NEXT_PUBLIC_ENABLE_DEMO_AUTH=true`.
2. Keep demo authentication disabled by default.
3. Require both development mode and explicit opt-in.
4. Never permit the demo authentication path in production.
5. Ensure the backend continues to enforce real authentication independently of frontend state.

## Problem 8: Non-Atomic Redis Rate-Limiter Expiration

Affected component:

`backend/node-server/src/middleware/rateLimiter.js`

## Required Solution

1. Replace separate Redis increment and expiry operations with an atomic Lua script or equivalent atomic transaction.
2. Increment the counter.
3. Set expiry only when initializing a new window.
4. Ensure a transient connection failure cannot leave a permanent rate-limit key.
5. Preserve existing limits and response headers.

## Problem 9: Dynamic MCP SDK `exec()` Bridge

Affected component:

`backend/ai-engine/mcp/__init__.py`

## Required Solution

1. Investigate why the local `mcp/` package shadows the installed MCP SDK.
2. Evaluate renaming the local package to a non-conflicting name, such as `mcp_bridge` or `mcp_subsystem`.
3. Update imports consistently across the entire AI Engine.
4. Preserve the official installed MCP SDK integration.
5. Remove the dynamic `exec()` bridge if the package rename resolves the collision.
6. Verify all MCP clients, adapters, and tools still initialize correctly.

Do not rename packages without checking all import paths and tests.

---

# PHASE 8 — LOW: AI Data Leakage Prevention and Final Security Verification

Finding: LOW-04

Affected components:

- `backend/ai-engine/agents/verification/gap_analysis_agent.py`
- `backend/ai-engine/agents/discovery/web_research_agent.py`
- `backend/ai-engine/graph/nodes/extraction_nodes.py`

## Problem: Sensitive Internal Information in External Search Queries

ResearchForge uses internal documents and research findings to formulate follow-up queries.

These queries are subsequently sent to external providers such as Tavily and Exa.

A manipulated document or indirect prompt injection could influence the generated query and cause sensitive document fragments, credentials, or personal information to be sent to external services.

This is a POTENTIAL finding, not a confirmed successful exfiltration.

## Required Solution

1. Add a configurable option to disable external web search for document-only research runs.
2. Inspect the complete flow from internal document extraction to follow-up query generation.
3. Treat internal documents, extracted claims, and LLM-generated search queries as untrusted inputs.
4. Apply appropriate secret and personal-data filtering before external transmission.
5. Enforce reasonable query length and count limits.
6. Prevent obvious credentials, tokens, database connection strings, and sensitive personal information from being sent externally.
7. Avoid relying exclusively on regex filtering.
8. Consider a human approval step before external searches when a run uses confidential internal documents.
9. Maintain the existing Groq, Hugging Face, Tavily, and Exa integration behavior where permitted.
10. Ensure prompt injection cannot override the external-data-sharing policy.

## Regression Tests

- Sensitive credential patterns are removed or rejected.
- Private document fragments are not automatically forwarded to external search providers.
- Document-only mode does not invoke external search.
- Approved external research continues working.
- Prompt injection cannot disable the data-sharing restrictions.

---

# 3. Complete Regression and Security Verification

After completing all phases, conduct a fresh security verification against the actual modified source tree.

Do not rely on the previous audit's status labels.

## A. Tenant Isolation

Verify:

- User-level memory isolation.
- Workspace-level memory isolation.
- Project-level RAG isolation.
- Evidence and snapshot isolation.
- Knowledge graph authorization.
- MCP call authorization.
- Fallback query isolation.

## B. Authentication and RBAC

Verify:

- Better Auth login and logout.
- Google OAuth.
- GitHub OAuth.
- Session expiration.
- Refresh-token rotation.
- Refresh-token replay protection.
- OWNER permissions.
- ADMIN permissions.
- MEMBER permissions.
- VIEWER read-only restrictions.

## C. Frontend Security

Verify:

- Stored XSS prevention.
- Markdown URL sanitization.
- Citation URL validation.
- Knowledge Graph URL validation.
- User profile image URL validation.
- CSP restrictions.
- Secure external links.

## D. Backend and API Security

Verify:

- Authentication on protected routes.
- Workspace membership checks.
- Input validation.
- Error response sanitization.
- Rate limiting.
- SSRF protection.
- Upload validation.
- Export path containment.
- Internal service authentication.

## E. Agentic AI and MCP Security

Verify:

- Prompt injection trust boundaries.
- System and human message separation.
- Untrusted document handling.
- Tool permission enforcement.
- Autonomous agent user-context propagation.
- MCP database failure behavior.
- External query data-leakage prevention.
- LangGraph iteration and resource limits.
- MCP schema validation.

## F. Dependency Security

Run:

- `npm audit` in the frontend.
- `npm audit` in the Node.js backend.
- `pip-audit` in the AI Engine environment.
- Appropriate lockfile and dependency consistency checks.

Do not install dependencies globally or outside the project's intended environment.

## G. Build and Functional Tests

Run all available:

- Frontend linting.
- Frontend production build.
- Node.js test suites.
- Python test suites.
- API integration tests.
- Database repository tests.
- MCP tests.
- RAG tests.
- Authentication tests.

Do not report a test as passed if it was not actually executed.

---

# 4. Mandatory Phase Execution Protocol

Complete the remediation in the following order:

1. Phase 1 — Critical memory isolation.
2. Phase 2 — Evidence isolation and RBAC.
3. Phase 3 — Dependency vulnerabilities.
4. Phase 4 — Authentication and refresh-token security.
5. Phase 5 — XSS and URL validation.
6. Phase 6 — MCP permissions and RAG isolation.
7. Phase 7 — SSRF, error handling, and infrastructure hardening.
8. Phase 8 — AI data leakage prevention and final verification.

For EACH phase:

1. Inspect the relevant source code.
2. Prepare a concise implementation plan.
3. Implement the fixes.
4. Add regression tests.
5. Run the relevant tests.
6. Inspect the final changes.
7. Report the exact files modified.
8. Report the findings addressed.
9. Report any remaining issues.
10. Confirm whether the phase acceptance criteria passed.

Do not start the next phase while the current phase has unresolved implementation failures.

If a phase fails:

- Identify the reason.
- Correct the implementation.
- Rerun the tests.
- Do not hide the failure or mark the phase complete prematurely.

If an implementation requires a breaking schema or dependency change, explain the impact and choose the safest compatible approach before proceeding.

---

# 5. Final Deliverables

Create or update the following documentation:

### A. Security Remediation Report

`ResearchForge-Security-Remediation-Report.md`

Include:

- Original finding ID.
- Original severity.
- Root cause.
- Implemented solution.
- Files modified.
- Regression tests added.
- Test execution results.
- Final status.

### B. Dependency Audit Report

`ResearchForge-Dependency-Audit.md`

Include:

- Previous dependency version.
- Updated dependency version.
- Vulnerability advisory.
- Compatibility considerations.
- Remaining vulnerabilities.
- Python scan results.

### C. Final Security Verification Report

`ResearchForge-Final-Security-Verification.md`

Include:

- All 16 original findings.
- Final status of each finding.
- Tests executed.
- Passed and failed test counts.
- Remaining risks.
- Unverified areas.
- Any architectural changes.
- Production-readiness assessment.

Use the following statuses:

- FIXED — Root cause resolved and regression tests passed.
- PARTIALLY FIXED — Some remediation implemented, but acceptance criteria remain incomplete.
- OPEN — Issue remains unresolved.
- NOT VERIFIED — Insufficient evidence or tests to confirm the fix.
- NOT APPLICABLE — Explain why the finding no longer applies.

Do not use FIXED merely because the code was modified.

---

# 6. Final Acceptance Criteria

The remediation is considered complete only when:

1. No global or unscoped cross-tenant memory query remains.
2. No cross-tenant SourceSnapshot fallback remains.
3. VIEWER cannot perform unauthorized memory or knowledge graph writes.
4. Next.js and Zod vulnerabilities are resolved through verified compatible upgrades.
5. Python dependency vulnerability scanning has actually completed.
6. Refresh-token replay protection works across restarts and multiple instances.
7. GET session requests do not perform destructive refresh-token rotation.
8. Dangerous URL schemes cannot reach frontend anchor elements.
9. MCP authorization fails closed and autonomous agents receive trusted user/role context.
10. RAG retrieval enforces project and workspace boundaries.
11. SSRF protections handle IPv6, IPv4-mapped IPv6, and DNS rebinding.
12. Production errors do not disclose internal exception details.
13. Production CSP and URL validation are appropriately restrictive.
14. AI Engine network binding and rate limits are tenant-safe.
15. Redis rate-limit expiration is atomic.
16. External search queries cannot automatically disclose obvious sensitive internal information.
17. All relevant regression tests pass.
18. Existing ResearchForge features continue functioning.

The final assessment must clearly distinguish between repository-level security verification and deployment-level security verification.

Do not claim that ResearchForge is fully production-secure if Neon permissions, Redis ACL/TLS, reverse-proxy configuration, production secrets, or live penetration testing remain unverified.

---

# 7. Final Instruction

Begin with Phase 1 and proceed sequentially through Phase 8.

Prioritize actual security improvements over superficial code changes.

Preserve the existing ResearchForge architecture and functionality.

Do not rewrite the application, introduce unnecessary technologies, or remove existing working features.

Do not skip tests.

Do not fabricate test results.

Do not mark unresolved findings as fixed.

The final objective is a secure, tenant-isolated, permission-controlled, dependency-hardened, and reliably tested ResearchForge application.