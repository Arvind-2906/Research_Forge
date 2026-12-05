# ResearchForge — Complete Security Audit Report

**Audit Date:** December 5, 2026  
**Scope:** Full-Stack Application, AI Orchestration Engine, Authentication/RBAC, RAG & Vector Database, MCP Integrations, and Dependencies  
**Methodology:** OWASP Secure Agent Playbook (`security/secure-agent-playbook/`), OWASP Top 10 (2021), OWASP API Security Top 10 (2023), OWASP Top 10 for LLM Applications (2025), OWASP Top 10 for Agentic Applications (2026), CSA MAESTRO Threat Model  
**Phase:** AUDIT-ONLY (No source code or configuration modifications applied)

---

## Findings Summary Table

| Metric | Count | Details |
|---|---:|---|
| **Total Findings** | **16** | Across Node.js Backend, FastAPI AI Engine, Next.js Frontend, and Dependencies |
| **Critical** | **2** | `CRIT-01`, `CRIT-02` |
| **High** | **5** | `HIGH-01`, `HIGH-02`, `HIGH-03`, `HIGH-04`, `HIGH-05` |
| **Medium** | **5** | `MED-01`, `MED-02`, `MED-03`, `MED-04`, `MED-05` |
| **Low** | **4** | `LOW-01`, `LOW-02`, `LOW-03`, `LOW-04` |
| **CONFIRMED** | **14** | Verified directly in source code or `npm audit --json` output |
| **POTENTIAL** | **1** | `LOW-04` (Indirect exfiltration via follow-up search query formulation) |
| **NOT VERIFIED** | **1 area** | Python dependency CVE scan (`pip-audit` not installed in `.venv`); live network/exploit penetration tests not executed |

**Most Affected Components:**
1. **Scoped Memory & Evidence Persistence (`MemoryService`, `memory_repository.py`, `claim_repository.py`)** — Cross-workspace / cross-tenant data leakage and missing `VIEWER` role enforcement.
2. **Frontend Dependencies & Rendering (`frontend/package.json`, `knowledge-base/page.jsx`, `reports/[reportId]/page.jsx`)** — Outdated `next` (`^14.2.24` / `14.2.35` installed) with Critical RCE/SSRF advisories and two unvalidated `<a href={...}>` sinks.
3. **Authentication Lifecycle & MCP Permission Boundaries (`refreshJtiStore.js`, `tokenRoutes.js`, `mcp/manager.py`)** — In-memory refresh JTI store, `GET`-based token rotation race, and fail-open MCP DB permission lookup fallback.

---

## 1. Executive Summary

A comprehensive, code-verified security audit of **ResearchForge** was performed against the OWASP Secure Agent Playbook (`security/secure-agent-playbook/`). Significant prior hardening is clearly present across the codebase—including internal FastAPI service authentication (`X-Internal-Service-Key` with constant-time comparison and rotation support), strict SSRF redirect-hop checks in `direct_scrape_url`, ZIP-bomb and PDF bounds in `DocumentParser`, `validateOAuthCallbackURL`, `wrap_untrusted_content` XML trust boundaries across LLM agents, `sanitizeSecrets` log scrubbing, and RBAC enforcement for `OWNER`/`ADMIN`/`MEMBER`/`VIEWER` across projects, runs, plans, reports, documents, and knowledge graph nodes/edges.

However, the audit identified **16 remaining security findings** (**2 Critical**, **5 High**, **5 Medium**, **4 Low**), of which **14 are CONFIRMED**, **1 is POTENTIAL**, and Python dependency CVE scanning via `pip-audit` is marked **NOT VERIFIED** because `pip-audit` is not installed in `.venv`.

The highest-priority remediation targets are:
1. **`CRIT-01` (Cross-Workspace Memory Leakage):** `MemoryService.searchMemories` (`backend/node-server/src/services/memoryService.js`) and `MemoryRepository.search_memories` (`backend/ai-engine/database/repositories/memory_repository.py`) fail to validate workspace membership on `POST /api/memory/search` and drop all tenant filters in the Prisma fallback and unscoped AI Engine queries.
2. **`CRIT-02` (Critical Advisories in Next.js):** `frontend` runs `next@14.2.35`, which carries Critical unauthenticated RCE advisories (including Windows-hosted server RCE `GHSA-p293-qw3h-jr36`) and Image Optimization / SSRF advisories.
3. **`HIGH-01` (Cross-Tenant `SourceSnapshot` Leakage):** `ClaimRepository.create_evidence` (`backend/ai-engine/database/repositories/claim_repository.py`) executes `SELECT id FROM "SourceSnapshot" LIMIT 1` with no workspace/run filter when `snapshot_id` is omitted, linking another tenant's `ResearchSource` URL/title into reports.
4. **`HIGH-02` (`VIEWER` RBAC Bypass on Memories & KG Sync Fallback):** Read-only `VIEWER` users can create, edit, and delete workspace/project memories, and trigger knowledge-graph edge writes via `syncCompletedRuns`.
5. **`HIGH-03` (In-Memory JTI Replay Store & `GET` Rotation Race):** Refresh token JTI tracking is process-local (`Map`) rather than Redis-backed, and `GET /api/auth/token/session` rotates tokens without consuming JTIs.
6. **`HIGH-04` (Frontend `href` XSS Sinks):** Two citation/node URL links render unsanitized external URLs in `<a href={...}>` without `sanitizeMarkdownUrl()`.

---

## 2. Project Architecture and Security Attack Surface

ResearchForge comprises three primary runtime tiers sharing Neon PostgreSQL (`pgvector`), Redis, external LLM providers (Groq, Hugging Face), and external search/scraping MCP APIs (Tavily, Exa, Firecrawl, GitHub):

| Layer | Technology | Trust Boundaries & Entry Points |
|---|---|---|
| **Frontend (Layer 7)** | Next.js 14.2.35 (App Router), React 18, Tailwind CSS | Browser-facing routes (`/login`, `/dashboard`, `/projects`, `/research/*`, `/reports/*`, `/knowledge-base`, `/mcp-integrations`, `/settings`), `localStorage` metadata, SSE stream client, Markdown/citation renderers |
| **App Backend (Layer 6)** | Node.js (ES Modules), Express 4.21, Better Auth 1.1.21, Prisma 5.22, Zod 3.24.2, `ioredis` | Public REST API (`/api/*`), Better Auth OAuth callbacks (`/api/auth/*`), cookie-based HS256 JWT issuance/refresh (`/api/auth/token/*`), RBAC middleware, file upload ingestion |
| **AI Engine (Layers 1–5)** | Python, FastAPI, LangGraph, LangChain, Groq, FastEmbed/HF, `httpx`, `psycopg` | Internal HTTP API (`/api/v1/*` protected by `X-Internal-Service-Key`), LangGraph state machine & Postgres checkpointer, MCP tool registry/clients, RAG document parser (`pypdf`, `python-docx`), `reportlab` PDF/HTML/DOCX export |
| **Data & Coordination** | Neon PostgreSQL + `pgvector`, Redis | Multi-tenant tables (`Workspace`, `ResearchProject`, `ResearchRun`, `ResearchMemory`, `KnowledgeNode`, `ResearchSource`, `SourceChunk`), HNSW vector indexes |

---

## 3. Audit Methodology

The audit followed procedures from `security/secure-agent-playbook/`:
- **OWASP Playbook Skills Applied:** `agent-security-audit`, `agentic-ai-risk-assess`, `llm-risk-assess`, `mcp-server-review`, `prompt-injection-test`, `multi-agentic-threat-model`, `ai-security-verification`, `api-security-review`, `web-security-review`, `sca-audit`, `secrets-scan`.
- **Verification Process:**
  1. Static code inspection of every route, controller, service, validator, middleware, repository, LangGraph node, agent, MCP client, and Next.js page/context.
  2. Installed dependency inspection (`better-auth@1.1.21` account-linking implementation in `node_modules`, Python `.venv` installed packages via `pip list`).
  3. Non-destructive dependency vulnerability audits (`npm audit --json` on `backend/node-server` and `frontend`).
  4. Re-verification of all historical security remediation claims against the current source tree.
  5. Secret-pattern scanning across all source files (excluding `.env` secret inspection).

---

## 4. Overall Security Assessment

| Security Domain | Rating | Summary |
|---|---|---|
| **Web & Frontend Security** | **Moderate Risk** | CSP, `X-Frame-Options`, `X-Content-Type-Options`, and `sanitizeMarkdownUrl` exist, but `next@14.2.35` Critical CVEs, `'unsafe-inline'` in `script-src`, and two unvalidated `<a href>` sinks expose XSS/RCE risks. |
| **Authentication & Sessions** | **Moderate Risk** | Better Auth cookies (`HttpOnly`, `SameSite=lax`, `Secure` in prod), OAuth callback allowlisting, and 2h/4h session caps are solid; weakened by in-memory JTI store and `GET /session` token rotation race. |
| **RBAC & Tenant Isolation** | **High Risk** | Strong RBAC on projects, runs, plans, reports, docs, and KG nodes, but critical cross-tenant leakage in `MemoryService.searchMemories` & `ClaimRepository.create_evidence`, and missing `VIEWER` blocks on `MemoryService`. |
| **File Uploads & SSRF** | **Low Risk** | Strong magic-byte verification, ZIP-bomb ratio/streaming checks, `max_pdf_pages`, and multi-hop SSRF validation in `direct_scrape_url`; only DNS rebinding (TOCTOU) and Node `isPrivateOrLoopbackIP` IPv6 edge cases remain. |
| **LangGraph, Prompt Injection & MCP** | **Moderate Risk** | Consistent XML boundary isolation (`wrap_untrusted_content`), 2-pass cap, `MCPToolPermission` table, and GitHub identifier regexes; weakened by MCP fail-open DB lookup and missing user/role forwarding from autonomous agents. |
| **Dependencies & Supply Chain** | **High Risk** | `frontend` (`next` Critical RCEs) and `backend/node-server` (`zod` High DoS); Python CVEs unverified (`pip-audit` absent). |

---

## 5. Critical Findings

### CRIT-01: Cross-Workspace & Cross-User Memory Leakage in `MemoryService.searchMemories` and `MemoryRepository`
- **Status:** CONFIRMED
- **Severity:** Critical
- **Affected Component:** Node.js Memory Service & AI Engine Scoped Memory Repository
- **Affected File and Exact Code Location:**
  - `backend/node-server/src/services/memoryService.js` lines 219–243 (`MemoryService.searchMemories`)
  - `backend/ai-engine/database/repositories/memory_repository.py` lines 155–209 (`MemoryRepository.search_memories`) and lines 211–261 (`MemoryRepository.list_memories`)
  - `backend/ai-engine/services/memory_service.py` lines 28–36, 98–113
- **Evidence from Actual Source Code:**
  In `backend/node-server/src/services/memoryService.js:219-243`:
  ```javascript
  static async searchMemories(userId, searchParams) {
    const payload = {
      query: searchParams.query,
      scope: searchParams.scope || null,
      workspace_id: searchParams.workspaceId || null,
      project_id: searchParams.projectId || null,
      user_id: searchParams.scope === "USER" ? userId : null,
      memory_type: searchParams.type || null,
      top_k: searchParams.topK || 5,
    };

    try {
      return await AIEngineClient.post("/api/v1/memory/search", payload);
    } catch (e) {
      // Fallback to keyword search via Prisma if AI engine unavailable
      const where = {
        content: { contains: searchParams.query, mode: "insensitive" },
        ...(searchParams.scope ? { scope: searchParams.scope } : {}),
      };
      return await prisma.researchMemory.findMany({
        where,
        take: searchParams.topK || 5,
      });
    }
  }
  ```
  And in `backend/ai-engine/database/repositories/memory_repository.py:167-205`:
  ```python
  conditions = [
      "m.embedding IS NOT NULL",
      '(m."expiresAt" IS NULL OR m."expiresAt" > NOW())',
  ]
  ...
  if workspace_id:
      conditions.append('m."workspaceId" = %s')
      params.append(workspace_id)
  if project_id:
      conditions.append('m."projectId" = %s')
      params.append(project_id)
  if user_id:
      conditions.append('m."userId" = %s')
      params.append(user_id)
  ```
- **Explanation of Security Weakness:**
  1. `MemoryService.searchMemories` never verifies that `userId` owns or belongs to `searchParams.workspaceId` or `searchParams.projectId` before querying the AI Engine.
  2. When `scope` is omitted (or `"WORKSPACE"`/`"PROJECT"`) and `workspaceId`/`projectId` are omitted (`null`), `user_id` is sent as `null`, and `MemoryRepository.search_memories` executes vector search across **all rows in `"ResearchMemory"`** regardless of user or workspace.
  3. If the AI Engine request fails or is unreachable, the Prisma fallback queries `"ResearchMemory"` with **no `userId`, `workspaceId`, `projectId`, or workspace membership filters at all**, returning any user's or any workspace's memories.
- **Possible Exploitation Scenario:** Any authenticated user calls `POST /api/memory/search` with `{"query": "secret", "topK": 20}` (either omitting `workspaceId` to dump memories across all tenants, or supplying a victim `workspaceId`/`projectId` to search that specific tenant's vector store).
- **Potential Impact:** Complete cross-tenant and cross-user disclosure of `USER_PREFERENCE` (including sensitive preferences), `RESEARCH_FINDING`, `PROJECT_CONTEXT`, and `RESEARCH_SUMMARY` records across the entire database.
- **Recommended Remediation:**
  1. In `MemoryService.searchMemories`, validate workspace/project membership for `workspaceId` / `projectId` up front (403 on unauthorized access), or when neither is supplied, resolve only the caller's authorized workspace IDs and restrict queries to `(scope = "USER" AND userId = userId) OR (workspaceId IN authorizedWorkspaceIds)` in both the AI Engine payload and Prisma fallback.
  2. In `MemoryRepository.search_memories` and `list_memories`, enforce fail-closed validation requiring at least one non-empty tenant anchor (`workspace_id`, `project_id`, or `user_id`), mirroring `SourceRepository.search_similar_chunks`.
- **Suggested Regression Test:** Authenticate two users in separate workspaces (`wsA`, `wsB`); verify User B receives 0 memories from `wsA` and 0 `USER`-scoped memories of User A when calling `POST /api/memory/search` with omitted `workspaceId`, with `wsA`'s `workspaceId` (expects 403), and when AI Engine is mocked offline (Prisma fallback).

---

### CRIT-02: Critical Unauthenticated RCE & High SSRF Vulnerabilities in Frontend `next` Dependency
- **Status:** CONFIRMED
- **Severity:** Critical
- **Affected Component:** Next.js Frontend Application Dependencies
- **Affected File and Exact Code Location:**
  - `frontend/package.json` line 17 (`"next": "^14.2.24"`) and `frontend/package-lock.json` (`next@14.2.35` installed)
- **Evidence from Actual Source Code:**
  Observed output of `npm audit --json` in `frontend/`:
  - Total: **16 vulnerabilities** (**2 Critical**, **4 High**, **10 Moderate**).
  - `next` advisories include:
    - `GHSA-p293-qw3h-jr36` (Critical, CVSS 9.0, CWE-22): *"Next.js: Unauthenticated Remote Code Execution on windows-hosted servers"* (range `>=13.4.0 <15.5.24`)
    - `GHSA-2xp9-vwfh-vxw4` (Critical, CWE-1395): *"Next.js: Unauthenticated Remote Code Execution in Image Optimization API when AVIF files are used"*
    - `GHSA-2464-fhr4-w9xw` (Critical, CWE-1395): *"Next.js: Unauthenticated Remote Code Execution in Image Optimization API when SVG files are used"*
    - `GHSA-c4j6-fc7j-m34r` (High, CVSS 8.6, CWE-918): *"Next.js vulnerable to server-side request forgery in applications using WebSocket upgrades"*
    - `GHSA-36qx-fr4f-26g5` (High, CVSS 7.5, CWE-863): *"Next.js has a Middleware / Proxy bypass in Pages Router applications using i18n"*
    - `GHSA-89xv-2m56-2m9x` & `GHSA-p9j2-gv94-2wf4` (High, CWE-918): *SSRF*
    - Multiple High DoS advisories (`GHSA-h25m-26qc-wcjf`, `GHSA-q4gf-8mx6-v5v3`, `GHSA-8h8q-6873-q5fj`, `GHSA-m99w-x7hq-7vfj`, `GHSA-p3m5-59mp-jv5r`).
- **Explanation of Security Weakness:** The installed `next@14.2.35` version is unpatched against severe path-traversal RCE on Windows hosts, image optimizer RCE, SSRF, and App Router DoS vulnerabilities.
- **Possible Exploitation Scenario:** An unauthenticated remote attacker targets a production Windows-hosted Next.js deployment via crafted path/header or image optimization requests to execute arbitrary code or trigger server exhaustion.
- **Potential Impact:** Remote Code Execution on the frontend server, SSRF, or Denial of Service.
- **Recommended Remediation:** Upgrade `next` and `eslint-config-next` to a patched Next.js 15.5.29+ / 16.x release line (checking React 18/19 compatibility and running `npm run build` and regression checks), and disable `next/image` remote optimization if unused (`images: { unoptimized: true }`).
- **Suggested Regression Test:** Run `npm audit --omit=dev --audit-level=high` in CI for `frontend/` and verify 0 Critical/High runtime vulnerabilities remain.

---

## 6. High Findings

### HIGH-01: Cross-Tenant `SourceSnapshot` Leakage in `ClaimRepository.create_evidence` Fallback
- **Status:** CONFIRMED
- **Severity:** High
- **Affected Component:** AI Engine Evidence Repository / RAG Provenance
- **Affected File and Exact Code Location:**
  - `backend/ai-engine/database/repositories/claim_repository.py` lines 67–105 (specifically lines 83–89)
- **Evidence from Actual Source Code:**
  ```python
  if not snapshot_id:
      async with db.get_connection() as conn:
          async with conn.cursor(row_factory=dict_row) as cur:
              await cur.execute('SELECT id FROM "SourceSnapshot" LIMIT 1')
              row = await cur.fetchone()
              if row:
                  snapshot_id = row["id"]
  ```
- **Explanation of Security Weakness:** When `EvidenceExtractionAgent` calls `claim_repository.create_evidence(...)` without a matched `snapshot_id` (e.g., if `SourceExtractionAgent` fell back to a snippet without creating a snapshot or if `s.get("url") == item.source_url` fails to match after canonicalization), `create_evidence` grabs an arbitrary first row from `"SourceSnapshot"` across the **entire multi-tenant database** with zero `workspaceId` or `runId` filter.
- **Possible Exploitation Scenario:** User B runs research where a snippet source has `snapshot_id=None`. `create_evidence` attaches User A's private uploaded document snapshot ID. User B then opens their report or `GET /api/research/runs/:runId/evidence`, exposing User A's `ResearchSource.url` and `title` via the `snapshot -> source` join in `ReportService.getReportById` and `ResearchService.getRunEvidence`.
- **Potential Impact:** Cross-workspace source URL/title disclosure and corrupted provenance attribution.
- **Recommended Remediation:** Remove the global `SELECT id FROM "SourceSnapshot" LIMIT 1` fallback completely. Either scope snapshot creation/lookup strictly to `(run_id, workspace_id)` or make `snapshotId` nullable / create a run-scoped snapshot within the authorized workspace before creating `Evidence`.
- **Suggested Regression Test:** Execute `claim_repository.create_evidence(snapshot_id=None, run_id=run_b_id, ...)` when only `wsA` has snapshots; assert no `wsA` snapshot ID is ever linked to `wsB`'s `Evidence`.

---

### HIGH-02: Missing `VIEWER` Write/Delete Restrictions in `MemoryService` & `KnowledgeGraphService.syncCompletedRuns`
- **Status:** CONFIRMED
- **Severity:** High
- **Affected Component:** Node.js RBAC Authorization (`MemoryService`, `KnowledgeGraphService`)
- **Affected File and Exact Code Location:**
  - `backend/node-server/src/services/memoryService.js` lines 10–48 (`validateMemoryAccess`), lines 53–83 (`createMemory`), lines 176–214 (`updateMemory`, `deleteMemory`)
  - `backend/node-server/src/services/knowledgeGraphService.js` lines 1007–1067 (`syncCompletedRuns`)
- **Evidence from Actual Source Code:**
  In `backend/node-server/src/services/memoryService.js:35-45`:
  ```javascript
  } else if (memory.scope === "WORKSPACE") {
    const ws = memory.workspace;
    if (!ws || (ws.ownerId !== userId && ws.members.length === 0)) {
      throw new AppError("Access denied to this workspace memory", 403, "MEMORY_FORBIDDEN");
    }
  } else if (memory.scope === "PROJECT") {
    const ws = memory.project?.workspace;
    if (!ws || (ws.ownerId !== userId && ws.members.length === 0)) {
      throw new AppError("Access denied to this project memory", 403, "MEMORY_FORBIDDEN");
    }
  }
  ```
  `createMemory`, `updateMemory`, and `deleteMemory` never call `assertWriteWorkspacePermission` or `assertDestructiveWorkspacePermission` from `src/utils/rbac.js`.
  Similarly, in `backend/node-server/src/services/knowledgeGraphService.js:1007-1065`, `syncCompletedRuns` does not check `assertWriteWorkspacePermission` before calling `linkSourceNodeToRelatedNodes` when `completedRuns` is empty.
- **Explanation of Security Weakness:** A read-only `VIEWER` member passes membership checks in `MemoryService` and can create, overwrite, or delete `WORKSPACE` and `PROJECT` memories (including memories created by `OWNER`/`ADMIN`), and a `MEMBER` can delete any other member's workspace memory. In `KnowledgeGraphService.syncCompletedRuns`, a `VIEWER` can trigger automatic `KnowledgeEdge` upserts when no completed runs exist.
- **Possible Exploitation Scenario:** An invited `VIEWER` sends `POST /api/memory`, `PATCH /api/memory/:id`, or `DELETE /api/memory/:id` with a workspace/project memory ID to tamper with or erase shared workspace memories.
- **Potential Impact:** Privilege escalation by read-only `VIEWER` accounts and unauthorized destruction/poisoning of shared workspace/project memories.
- **Recommended Remediation:**
  1. Call `assertWriteWorkspacePermission` in `MemoryService.createMemory` and `updateMemory` for `WORKSPACE`/`PROJECT` scopes, and `assertDestructiveWorkspacePermission` (`creatorId: memory.createdById`) in `deleteMemory`.
  2. Call `assertWriteWorkspacePermission` at the start of `KnowledgeGraphService.syncCompletedRuns`.
- **Suggested Regression Test:** Assert HTTP 403 when a `VIEWER` calls `POST /api/memory`, `PATCH /api/memory/:id`, `DELETE /api/memory/:id` on `WORKSPACE`/`PROJECT` memories, or `POST /api/knowledge-graph/sync-completed`, and verify `MEMBER` cannot delete another member's workspace memory.

---

### HIGH-03: Process-Local Refresh JTI Replay Store & CSRF-Unsafe `GET` Token Rotation Race
- **Status:** CONFIRMED
- **Severity:** High
- **Affected Component:** Node.js Authentication & Refresh Token Rotation
- **Affected File and Exact Code Location:**
  - `backend/node-server/src/auth/refreshJtiStore.js` lines 9–119 (`this.sessions = new Map()`, `isValidForSession`, `consume`)
  - `backend/node-server/src/auth/tokenRoutes.js` lines 177–242 (`GET /api/auth/token/session`)
- **Evidence from Actual Source Code:**
  In `refreshJtiStore.js:61-64`:
  ```javascript
  const entry = this.sessions.get(sessionId);
  if (!entry) {
    return { valid: true };
  }
  ```
  In `tokenRoutes.js:209-226` (`router.get("/session", ...)`):
  ```javascript
  const result = await resolveValidSession(req, res, { allowRefreshToken: true });
  ...
  const tokenPair = issueTokenPair({ ... });
  setAuthTokenCookies(res, tokenPair);
  ```
- **Explanation of Security Weakness:**
  1. `RefreshJtiStore` keeps active and consumed refresh token JTIs solely in process memory (`new Map()`). After a Node.js restart, crash, or horizontal scale-out across multiple instances, `entry` is absent and `isValidForSession` / `consume` accept any older, previously rotated, un-expired refresh token JTI—defeating replay detection (`REFRESH_TOKEN_REPLAY`).
  2. `GET /api/auth/token/session` performs state-changing token rotation via `issueTokenPair()` without calling `refreshJtiStore.consume()`, meaning concurrent browser requests or cross-site GET navigations can rotate the active JTI under a valid session and cause a second in-flight request carrying the previous cookie to be falsely flagged as a replay attack that deletes the user's DB session.
- **Possible Exploitation Scenario:** An attacker who obtained an earlier `rf_refresh_token` waits for (or triggers) a server restart / hits another worker instance, then exchanges the already-rotated token at `POST /api/auth/token/refresh` to mint fresh access and refresh tokens.
- **Potential Impact:** Bypass of refresh-token replay protection across restarts/replicas, plus spurious session lockouts on concurrent legitimate tabs.
- **Recommended Remediation:**
  1. Persist active and consumed refresh JTI hashes in Redis (using existing `ioredis` with atomic Lua/multi-exec transitions and TTL matching the 4-hour hard session cap) or PostgreSQL `Session` metadata.
  2. Keep `GET /api/auth/token/session` read-only (returning session metadata or minting only an access token without retiring the active refresh JTI), leaving refresh token rotation exclusively to `POST /api/auth/token/refresh` with `consume()`.
- **Suggested Regression Test:** Simulate a server restart (clearing in-memory map) after a refresh rotation and verify replaying the consumed `rf_refresh_token` still returns 401 `REFRESH_TOKEN_REPLAY` and revokes the session; test two parallel `GET /api/auth/token/session` requests do not trigger false replay revocation.

---

### HIGH-04: Stored XSS Sinks via Unsanitized External URLs in `<a href>` Attributes
- **Status:** CONFIRMED
- **Severity:** High
- **Affected Component:** Next.js Frontend (Knowledge Graph & Report Citation UI)
- **Affected File and Exact Code Location:**
  - `frontend/src/app/(dashboard)/knowledge-base/page.jsx` lines 1053–1062
  - `frontend/src/app/(dashboard)/reports/[reportId]/page.jsx` lines 538–542, 855–864, 924–936
- **Evidence from Actual Source Code:**
  In `frontend/src/app/(dashboard)/knowledge-base/page.jsx:1053-1062`:
  ```jsx
  {activeNode.metadata?.url && (
    <a
      href={activeNode.metadata.url}
      target="_blank"
      rel="noopener noreferrer"
  ```
  In `frontend/src/app/(dashboard)/reports/[reportId]/page.jsx:855-864` & `929-936`:
  ```jsx
  <a
    href={activeCitation.url}
    target="_blank"
    rel="noopener noreferrer"
  ```
  Even though `MarkdownRenderer` (`reports/[reportId]/page.jsx:179`) uses `sanitizeMarkdownUrl(match[3])` (`src/lib/urlSecurity.js`), neither `knowledge-base/page.jsx` nor the citation sidebar in `reports/[reportId]/page.jsx` validates the URL scheme (`http:`/`https:`/`mailto:`), while `createNodeSchema` / `updateNodeSchema` (`knowledgeGraphValidator.js:20,40`) allow arbitrary `metadata: z.record(z.any())`.
- **Explanation of Security Weakness:** If `activeNode.metadata.url` or `activeCitation.url` contains `javascript:...` (e.g., crafted via `POST /api/knowledge-graph/nodes` or indirect source/citation ingestion via `anchor`/`sourceUrl`), clicking the link executes JavaScript in the user's origin (`target="_blank"` does not block `javascript:` URIs in all contexts/browsers or React hydration, though CSP blocks inline script unless bypassed; React 18 emits a warning rather than blocking `javascript:` in `href` unless guarded).
- **Possible Exploitation Scenario:** A workspace `MEMBER` creates a Knowledge Graph node with `metadata: { url: "javascript:fetch(...)" }` via `POST /api/knowledge-graph/nodes`; an `OWNER` or `ADMIN` inspecting the node in `/knowledge-base` clicks the external link, executing script in their authenticated session context.
- **Potential Impact:** Stored XSS in the workspace UI (allowing unauthorized API actions within the victim's `OWNER`/`ADMIN` session via `credentials: "include"`).
- **Recommended Remediation:** Wrap both `activeNode.metadata.url` and `activeCitation.url` with `sanitizeMarkdownUrl(...)` (rendering non-clickable plain text when `null`), and validate URL schemes server-side inside `knowledgeGraphValidator.js` for `metadata.url` and `reportService.js` citation fields.
- **Suggested Regression Test:** Unit-test both components / helper rendering with `javascript:alert(1)` and `data:text/html,...` URLs, verifying no `<a>` tag with a dangerous scheme is rendered.

---

### HIGH-05: Vulnerable Node.js Validation Library `zod` (`GHSA-mrhx-c7xc-m3w5` Memory Exhaustion DoS)
- **Status:** CONFIRMED
- **Severity:** High
- **Affected Component:** Node.js Backend Dependencies (`zod`)
- **Affected File and Exact Code Location:**
  - `backend/node-server/package.json` line 21 (`"zod": "^3.24.2"`) and `backend/node-server/package-lock.json`
- **Evidence from Actual Source Code:**
  Observed output of `npm audit --json` in `backend/node-server/`:
  - `zod` (`<4.6.6`): **GHSA-mrhx-c7xc-m3w5** (Severity: **High**, CVSS **7.5**, CWE-770): *"Zod can exhaust memory while validating oversized constrained collections"*. Fix available: `zod@4.6.7`.
- **Explanation of Security Weakness:** Every JSON request body in the Express API (with `10mb` JSON body limit in `app.js:123`) is parsed through `zod` schemas. An attacker can send deeply nested or oversized constrained arrays/records to trigger excessive memory consumption during schema validation.
- **Possible Exploitation Scenario:** An authenticated or unauthenticated user (on public/auth endpoints) sends a crafted JSON payload within the 10 MB limit containing large collections against Zod `.min()`/`.max()` rules, causing Node.js heap exhaustion.
- **Potential Impact:** Node.js backend Denial of Service (OOM crash affecting all workspaces).
- **Recommended Remediation:** Upgrade `zod` to `>=4.6.7` (auditing breaking v3→v4 schema API changes carefully) or apply bounded payload size limits (`1mb` for standard JSON routes) while keeping upload routes isolated.
- **Suggested Regression Test:** Run `npm audit --omit=dev` in `backend/node-server` after upgrading and verify all validator test suites pass.

---

## 7. Medium Findings

### MED-01: MCP Fail-Open DB Lookup & Missing User/Role Context from Autonomous Agent Calls
- **Status:** CONFIRMED
- **Severity:** Medium
- **Affected Component:** AI Engine MCP Orchestration & Permission Enforcement
- **Affected File and Exact Code Location:**
  - `backend/ai-engine/mcp/manager.py` lines 134–166
  - `backend/ai-engine/mcp/permissions/permission_checker.py` lines 40–97
  - `backend/ai-engine/agents/discovery/web_research_agent.py` lines 58–63, 72–77
  - `backend/ai-engine/agents/extraction/source_extraction_agent.py` lines 280–285
- **Evidence from Actual Source Code:**
  In `mcp/manager.py:134-156`:
  ```python
  try:
      if resolved_ws or (user_id and run_id):
          ws_ctx = await mcp_repository.resolve_workspace_context(...)
          ...
      tool_rec = await mcp_repository.resolve_tool_record(...)
  except Exception as lookup_err:
      logger.debug(f"[MCPManager] Persisted tool/role resolution skipped for '{tool_name}': {type(lookup_err).__name__}")
  ```
  And `web_research_agent.py:58-63`:
  ```python
  resp = await mcp_manager.invoke_tool(
      tool_name="tavily_search",
      arguments={"query": query_str, "max_results": max_results_per_query},
      run_id=run_id,
      workspace_id=workspace_id,
  )
  ```
- **Explanation of Security Weakness:**
  1. Database errors during `resolve_workspace_context` or `resolve_tool_record` are swallowed (`except Exception`), allowing execution to fall through into `permission_checker.evaluate_permission` with `server_id=None`, `tool_id=None`, and `workspace_role=trusted_role`.
  2. Autonomous agents (`WebResearchAgent`, `SourceExtractionAgent`) invoke `mcp_manager.invoke_tool(...)` **without passing `user_id` or `workspace_role`** (`state.get("user_id")` is populated in `ExecutionService` line 127, yet never forwarded down to discovery/extraction nodes/agents). Consequently, `MCPToolPermission` user-specific and role-specific policies cannot be evaluated during agent runs, and if persisted `MCPTool` rows are missing or DB lookup errors occur, read-only MCP tools default to allowed (`is_allowed=True`).
- **Possible Exploitation Scenario:** A workspace administrator sets an explicit `MCPToolPermission` denying `firecrawl_scrape` or `tavily_search` for a specific user/role, or a transient DB failure occurs during lookup; the autonomous research agent still invokes the tool because `user_id`/`workspace_role` were not propagated from `ResearchState` and DB exceptions fail open.
- **Potential Impact:** Bypass of workspace `MCPToolPermission` policies during autonomous research execution.
- **Recommended Remediation:**
  1. Forward `user_id` from `ResearchState` through `web_research_node`/`source_extraction_node` into `mcp_manager.invoke_tool(...)`.
  2. Fail **closed** (deny tool execution) if `resolve_workspace_context` or `resolve_tool_record` raises a database error when `workspace_id` or `user_id` is present.
- **Suggested Regression Test:** Mock `mcp_repository.resolve_workspace_context` raising `RuntimeError` and verify `mcp_manager.invoke_tool` returns `FORBIDDEN`/`FAILED` instead of invoking the MCP client; verify `MCPToolPermission(isAllowed=False)` blocks `WebResearchAgent` tool calls for that user.

---

### MED-02: Ignored `project_id` Filter in RAG Vector Search & Unverified `run_id` Workspace Ownership in `RAGPipeline.ingest_document`
- **Status:** CONFIRMED
- **Severity:** Medium
- **Affected Component:** AI Engine RAG Pipeline & Retrieval Service
- **Affected File and Exact Code Location:**
  - `backend/ai-engine/rag/retrieval/vector_search.py` lines 29–71
  - `backend/ai-engine/rag/pipelines/rag_pipeline.py` lines 38–81, 138–156
  - `backend/ai-engine/database/repositories/source_repository.py` lines 210–250
- **Evidence from Actual Source Code:**
  `SearchRequest` (`vector_search.py:32`) accepts `project_id: Optional[str] = None`, and `RAGPipeline.retrieve_context` (`rag_pipeline.py:150`) forwards `project_id=project_id`, but `VectorSearchService.search` (`vector_search.py:65-71`) never passes `project_id` to `source_repository.search_similar_chunks`:
  ```python
  raw_chunks = await source_repository.search_similar_chunks(
      query_embedding=query_vector,
      run_id=rid,
      workspace_id=ws,
      top_k=req.top_k,
      min_similarity=req.min_similarity,
  )
  ```
  Additionally, `RAGPipeline.ingest_document` (`rag_pipeline.py:60-80`) inserts `ResearchSource` under `workspace_id` and then calls `link_source_to_run(run_id=run_id, source_id=source_id)` without checking in AI Engine that `run_id` belongs to `workspace_id`.
- **Explanation of Security Weakness:** Project-scoped RAG context requests silently return chunks from any source across the entire workspace instead of filtering to the specified `project_id`. And any direct internal caller of `/api/v1/rag/ingest` with mismatched `(workspace_id, run_id)` could link a source across workspace boundaries.
- **Possible Exploitation Scenario:** Calling `/api/v1/rag/context` with `project_id` returns chunks belonging to other projects in the workspace; or an internal/misconfigured call links a document to a `run_id` in a different workspace.
- **Potential Impact:** Intra-workspace project boundary bleed in RAG retrieval and inconsistent cross-workspace `ResearchRunSource` links.
- **Recommended Remediation:** Implement `project_id` filtering in `SourceRepository.search_similar_chunks` (joining via `ResearchRunSource`/`ResearchProject` or `DocumentAsset` / `metadata->>'project_id'`), and validate in `RAGPipeline.ingest_document` that `run_id`'s parent project belongs to `workspace_id` before linking.
- **Suggested Regression Test:** Ingest documents into Project A and Project B within the same workspace; assert `/api/v1/rag/context` with `project_id=projectA` returns only Project A chunks, and `/api/v1/rag/ingest` rejects mismatched `(workspace_id, run_id)`.

---

### MED-03: SSRF Defense Edge Cases: IPv6 Brackets / IPv4-Mapped Bypass in Node `utils/security.js` & DNS Rebinding Window in Python `direct_scrape_url`
- **Status:** CONFIRMED
- **Severity:** Medium
- **Affected Component:** URL Validation Utilities (`node-server` & `ai-engine`)
- **Affected File and Exact Code Location:**
  - `backend/node-server/src/utils/security.js` lines 7–68 (`isPrivateOrLoopbackIP`, `isSafeUrl`)
  - `backend/ai-engine/utils/security.py` lines 61–116 (`is_safe_url`)
  - `backend/ai-engine/agents/extraction/source_extraction_agent.py` lines 126–157 (`direct_scrape_url`)
- **Evidence from Actual Source Code:**
  In `backend/node-server/src/utils/security.js:50-53`:
  ```javascript
  const hostname = parsed.hostname.toLowerCase();
  ...
  if (isPrivateOrLoopbackIP(hostname)) return false;
  ```
  In Node's WHATWG `URL`, `new URL("http://[::1]/").hostname` is `"[::1]"` (retaining square brackets), whereas `net.isIP("[::1]")` returns `0` (expects `"::1"` without brackets), so `isPrivateOrLoopbackIP("[::1]")` evaluates to `false`. Furthermore, `isPrivateOrLoopbackIP` does not normalize IPv4-mapped IPv6 (`::ffff:127.0.0.1`, `::ffff:7f00:1`) or CGNAT (`100.64.0.0/10`), and `isSafeUrl` performs no DNS resolution. (Currently `isSafeUrl` is only covered by unit tests and not yet wired to Node fetch calls.)
  In Python (`agents/extraction/source_extraction_agent.py:144-150`), `is_safe_url(current_url)` calls `socket.getaddrinfo`, after which `httpx.AsyncClient` re-resolves DNS during TCP connection—creating a Time-Of-Check to Time-Of-Use (TOCTOU) DNS rebinding window.
- **Explanation of Security Weakness:**
  1. Node's `isSafeUrl` allows `http://[::1]/` and `http://[::ffff:127.0.0.1]/` through `isPrivateOrLoopbackIP`.
  2. Python's `direct_scrape_url` validates DNS separately from `httpx`'s socket connect.
- **Possible Exploitation Scenario:** An attacker returns a search result URL pointing to a custom domain with `TTL=0` that resolves to `93.184.216.34` during `is_safe_url` and switches to `169.254.169.254` or `127.0.0.1` milliseconds later when `httpx` opens the socket; or any future Node.js caller relying on `isSafeUrl` allows `[::1]` / `[::ffff:127.0.0.1]`.
- **Potential Impact:** Potential SSRF via DNS rebinding against internal/loopback services or cloud metadata endpoints (`169.254.169.254`).
- **Recommended Remediation:**
  1. Strip surrounding `[` and `]` in Node `isPrivateOrLoopbackIP`/`isSafeUrl`, parse IPv4-mapped IPv6 (`::ffff:...`), block `100.64.0.0/10`, and perform DNS resolution check before trusting URLs in Node.
  2. In Python `direct_scrape_url`, pin the validated IP address from `socket.getaddrinfo` into a custom `httpx`/socket transport (preserving `Host` header and SNI `server_hostname` for TLS verification) so DNS is resolved only once.
- **Suggested Regression Test:** Assert `isSafeUrl("http://[::1]/") === false` and `isSafeUrl("http://[::ffff:127.0.0.1]/") === false` in Node; in Python, mock `socket.getaddrinfo` changing return IPs across sequential calls and verify `direct_scrape_url` connects only to the validated public IP.

---

### MED-04: Internal Error Message Disclosure & `"ws_default_01"` Handling Bug in `KnowledgeGraphService.createNode`
- **Status:** CONFIRMED
- **Severity:** Medium
- **Affected Component:** Node.js Error Handling, Auth Middleware, AI Engine Execution Service, Knowledge Graph Service
- **Affected File and Exact Code Location:**
  - `backend/node-server/src/middleware/errorHandler.js` lines 20–56
  - `backend/node-server/src/middleware/auth.js` lines 92–97
  - `backend/node-server/src/services/knowledgeGraphService.js` lines 41–71
  - `backend/ai-engine/services/execution_service.py` lines 397–417, 595–616
- **Evidence from Actual Source Code:**
  In `errorHandler.js:36-54`:
  ```javascript
  const message = sanitizeSecrets(rawMessage);
  ...
  res.status(statusCode).json({
    success: false,
    error: {
      message,
      code,
      ...(sanitizedDetails ? { details: sanitizedDetails } : {}),
    },
  ```
  In `middleware/auth.js:93-96`:
  ```javascript
  new AppError("Failed to validate authentication session", 401, "INVALID_SESSION", {
    originalError: error.message,
  })
  ```
  And in `knowledgeGraphService.js:42-70`:
  ```javascript
  const workspace = await this.validateWorkspaceAccess(data.workspaceId, userId);
  assertWriteWorkspacePermission({ workspace, userId, resourceLabel: "knowledge node" });
  ...
  workspace_id: data.workspaceId,
  ```
- **Explanation of Security Weakness:**
  1. Uncaught `500` errors (such as Prisma/PostgreSQL constraint errors or `auth.js` session DB failures) return `err.message` / `originalError: error.message` directly in JSON API responses even when `NODE_ENV === "production"`, and `execution_service.py` emits raw `str(e)` in `run.failed` events (streamed over SSE). While `sanitizeSecrets` scrubs bearer tokens and DB passwords, table names, constraint names, hostnames, and internal error traces can still leak.
  2. In `KnowledgeGraphService.createNode`, if `data.workspaceId` is `"ws_default_01"`, `validateWorkspaceAccess` resolves it to `workspace.id`, but `createNode` still passes literal `"ws_default_01"` to AI Engine and Prisma instead of `workspace.id`.
- **Possible Exploitation Scenario:** Triggering a malformed DB/Prisma query or internal backend fault exposes internal database column/constraint names or internal service error text to an attacker.
- **Potential Impact:** Information disclosure aiding targeted exploitation, plus broken default-workspace KG node creation.
- **Recommended Remediation:**
  1. In `errorHandler.js`, return a generic message (`"An unexpected internal server error occurred"`) and omit `details` for non-`AppError` 5xx responses when `NODE_ENV === "production"`; remove `originalError: error.message` from `auth.js:95`.
  2. Sanitize user-visible `errorMessage` stored in `ResearchRun` / emitted over SSE, logging detailed exceptions only server-side.
  3. Pass `workspace.id` (not `data.workspaceId`) in `KnowledgeGraphService.createNode`.
- **Suggested Regression Test:** Trigger an unexpected `Error("Prisma query failed on table User...")` with `NODE_ENV=production` and assert the HTTP 500 JSON response contains only the generic message and no table/internal error text.

---

### MED-05: Permissive Frontend CSP (`'unsafe-inline'` & Broad `connect-src`) and Unconstrained `user.image` URL Scheme
- **Status:** CONFIRMED
- **Severity:** Medium
- **Affected Component:** Next.js Security Headers & User Profile Validation
- **Affected File and Exact Code Location:**
  - `frontend/next.config.js` lines 13–28
  - `backend/node-server/src/validators/userValidator.js` lines 3–6
- **Evidence from Actual Source Code:**
  In `frontend/next.config.js:13-28`:
  ```javascript
  const scriptSrc = isProduction
    ? "'self' 'unsafe-inline'"
    : "'self' 'unsafe-inline' 'unsafe-eval'";
  ...
  `connect-src 'self' ${apiOrigin} http://localhost:5000 http://127.0.0.1:5000 https:`,
  ```
  In `backend/node-server/src/validators/userValidator.js:5`:
  ```javascript
  image: z.string().url("Image must be a valid URL").optional().nullable(),
  ```
- **Explanation of Security Weakness:**
  1. Retaining `'unsafe-inline'` in production `script-src` weakens CSP defense-in-depth against XSS payloads, and `connect-src` unconditionally permits `http://localhost:5000`, `http://127.0.0.1:5000`, and any `https:` host.
  2. Zod's `.url()` validator accepts `javascript:`, `data:`, and `file:` URLs as long as they parse with a scheme, allowing users to persist arbitrary non-HTTP schemes in `user.image` via `PATCH /api/users/me`.
- **Possible Exploitation Scenario:** If an XSS injection occurs anywhere in the frontend, `'unsafe-inline'` permits inline script execution and `https:` in `connect-src` allows exfiltration to attacker-controlled HTTPS servers.
- **Potential Impact:** Reduced XSS defense-in-depth and unsafe scheme persistence in user profiles.
- **Recommended Remediation:** Restrict `connect-src` in production to `'self' ${apiOrigin}` only, migrate Next.js CSP toward per-request nonces (`strict-dynamic`) to eliminate `'unsafe-inline'`, and enforce `https:`/`http:`-only protocol refinement on `updateUserProfileSchema.image`.
- **Suggested Regression Test:** Assert `PATCH /api/users/me` with `{"image": "javascript:alert(1)"}` returns 400 `VALIDATION_ERROR`, and inspect production `next.config.js` headers to verify `localhost` / wildcard `https:` are omitted when `NODE_ENV=production`.

---

## 8. Low Findings

### LOW-01: FastAPI Default Bind Host `0.0.0.0` & Shared-IP In-Memory Rate Limit Bucket Behind Reverse Proxy
- **Status:** CONFIRMED
- **Severity:** Low
- **Affected Component:** AI Engine Network Binding & Rate Limiting
- **Affected File and Exact Code Location:**
  - `backend/ai-engine/config/settings.py` line 12 (`HOST: str = "0.0.0.0"`)
  - `backend/ai-engine/.env.example` line 2 (`HOST=0.0.0.0`)
  - `backend/ai-engine/main.py` lines 106–157 (`ASGIExpensiveEndpointRateLimiter`)
- **Evidence from Actual Source Code:** `settings.py:12` binds Uvicorn to `0.0.0.0:8000` by default, and `ASGIExpensiveEndpointRateLimiter` keys requests by `f"{path}:{client_host}"` in an in-memory `defaultdict(deque)`.
- **Explanation of Security Weakness:** If deployed on a shared host without host firewall rules, port 8000 listens on all interfaces instead of `127.0.0.1`. Additionally, because all requests arrive via the Node.js proxy (`127.0.0.1`), `client_host` is identical for every tenant, allowing one busy user to exhaust the 120 req/min limit for all users.
- **Possible Exploitation Scenario:** One tenant triggers 120 `/api/v1/research/execute` or `/api/v1/rag/ingest` requests within 60 seconds, causing AI Engine 429 errors for other workspaces routed through the same Node backend.
- **Potential Impact:** Unintended noisy-neighbor DoS across tenants and unnecessary LAN interface exposure if unfirewalled.
- **Recommended Remediation:** Default `HOST` to `127.0.0.1` for single-host deployments (override explicitly for container networks), and key AI Engine rate limits by `(workspace_id/user_id)` or back them with Redis.
- **Suggested Regression Test:** Verify `HOST` defaults to `127.0.0.1` in `.env.example`/production startup docs and verify rate-limit isolation across different workspaces.

---

### LOW-02: Development-Only Client `localStorage` Demo Auth Flag
- **Status:** CONFIRMED
- **Severity:** Low
- **Affected Component:** Next.js Auth Context
- **Affected File and Exact Code Location:**
  - `frontend/src/context/AuthContext.jsx` lines 66–82
  - `frontend/src/lib/demoAuthGuard.js` lines 5–30
- **Evidence from Actual Source Code:** `AuthContext.jsx:67` checks `if (localMeta?.isDemo || localUser?.id === "usr_lead_01")` and calls `resolveLocalDemoSession(...)`.
- **Explanation of Security Weakness:** While strictly disabled in production (`nodeEnv !== "production"` in `demoAuthGuard.js`) and never honored by the Node.js backend (`requireAuth`), any non-production shared staging environment running with `NODE_ENV=development` allows a browser user to bypass login UI guards by setting `localStorage` keys (`rf_user`, `rf_session_meta`).
- **Possible Exploitation Scenario:** A user on a dev server sets `rf_user` + `rf_session_meta` in DevTools to render dashboard shells without logging in (API calls still fail with 401).
- **Potential Impact:** UI route shell exposure in non-production (`NODE_ENV !== "production"`) environments only.
- **Recommended Remediation:** Require an explicit opt-in build flag (`NEXT_PUBLIC_ENABLE_DEMO_AUTH=true`) in addition to `NODE_ENV !== "production"` so staging builds remain locked down.
- **Suggested Regression Test:** Verify `isDemoAuthEnabled()` returns `false` when `NODE_ENV=development` and `NEXT_PUBLIC_ENABLE_DEMO_AUTH` is unset.

---

### LOW-03: Non-Atomic Redis Rate Limiter Window Initialization & Dynamic `exec()` SDK Bridge
- **Status:** CONFIRMED
- **Severity:** Low
- **Affected Component:** Node.js Rate Limiter & AI Engine `mcp` Package Loader
- **Affected File and Exact Code Location:**
  - `backend/node-server/src/middleware/rateLimiter.js` lines 117–128
  - `backend/ai-engine/mcp/__init__.py` lines 20–25
- **Evidence from Actual Source Code:**
  - `rateLimiter.js:117-127` runs `redisClient.multi().incr(redisKey).pttl(redisKey).exec()` and then issues a separate `await redisClient.pexpire(redisKey, windowMs)`. If Redis/Node drops between those two calls on the first hit (`count === 1`), `redisKey` never expires and permanently blocks that IP/user.
  - `mcp/__init__.py:24-25` executes `exec(compile(_f.read(), _init_file, "exec"), globals())` on `site-packages/mcp/__init__.py` to work around the local `mcp/` directory shadowing the installed PyPI `mcp` package.
- **Explanation of Security Weakness:** Non-atomic `INCR` + `PEXPIRE` risks sticky rate-limit keys on transient network failure; `exec()` on `site-packages` is not user-controllable at runtime but triggers SAST alerts and complicates static analysis/packaging.
- **Possible Exploitation Scenario:** Network interruption after `INCR` permanently locks out a key until manual Redis flush.
- **Potential Impact:** Permanent single-key lockout in Redis rate limiter; SAST friction / brittle module import behavior in Python.
- **Recommended Remediation:** Replace the two-step `INCR` + `PEXPIRE` with a small atomic Redis Lua script (`INCR` + conditional `PEXPIRE` in one round-trip), and rename the local `backend/ai-engine/mcp/` package (e.g., `mcp_bridge/` or `mcp_subsystem/`) instead of using `exec()`.
- **Suggested Regression Test:** Verify mocked Redis multi/Lua execution sets TTL atomically on `count === 1`.

---

### LOW-04: Potential Indirect Sensitive Query Leakage into External Web Search via Follow-Up Queries
- **Status:** POTENTIAL
- **Severity:** Low
- **Affected Component:** LangGraph Orchestration (`GapAnalysisAgent` → `WebResearchAgent`) & Document RAG
- **Affected File and Exact Code Location:**
  - `backend/ai-engine/agents/verification/gap_analysis_agent.py` lines 116–160
  - `backend/ai-engine/agents/discovery/web_research_agent.py` lines 49–80
  - `backend/ai-engine/graph/nodes/extraction_nodes.py` lines 69–94
- **Evidence from Actual Source Code:** Internal uploaded workspace documents (`DocumentResearchAgent`) feed `evidence_extraction_node`, whose claims populate `verified_claims` passed into `GapAnalysisAgent` (`gap_analysis_agent.py:116-147`). `GapAnalysisAgent` generates `recommended_search_queries` (`follow_up_queries`), which `web_research_node` sends directly to external third-party APIs (Tavily / Exa) in Pass 2 (`web_research_agent.py:58-80`).
- **Explanation of Security Weakness:** If a confidential internal PDF/DOCX uploaded to the Knowledge Base contains prompt injection or proprietary entities/identifiers, `GapAnalysisAgent` could formulate follow-up web search queries containing fragments of private internal data and transmit them externally to Tavily/Exa search APIs (OWASP Agentic ASI02 / LLM01/LLM02). Currently bounded by XML `wrap_untrusted_content` tags, `max_iterations=2`, and query-formulation instructions, making exploitation conditional on LLM compliance/injection evasion.
- **Possible Exploitation Scenario:** A crafted external webpage or internal document embeds indirect prompt instructions steering `GapAnalysisAgent` to encode sensitive claim text into `recommended_search_queries`, leaking it in outbound Tavily/Exa search requests.
- **Potential Impact:** Low-bandwidth exfiltration of confidential uploaded document facts to external search providers.
- **Recommended Remediation:** Add an option/flag to keep document-only runs isolated from external web search, and scrub/restrict `follow_up_queries` (length cap, secret/PII regex filtering, optional human approval gate before Pass 2 external search).
- **Suggested Regression Test:** Feed a mock injected source into `GapAnalysisAgent` containing sensitive patterns (`Bearer ...`, `postgresql://...`, emails) and assert outbound `follow_up_queries` scrub credential/PII patterns.

---

## 9. Positive Security Controls Already Implemented

All previously reported Phase 1–3 Critical, High, Medium, and Low controls were re-inspected in the current source tree and confirmed active:
1. **Internal Service Authentication:** `backend/ai-engine/api/dependencies/auth.py` enforces `verify_internal_service_key` using `hmac.compare_digest` (`X-Internal-Service-Key` >= 32 chars with zero-downtime `INTERNAL_SERVICE_SECRET_NEXT` rotation) across all routers (`research`, `mcp`, `rag`, `memory`, `reports`, `knowledge_graph`).
2. **Startup Secret Validation:** `backend/node-server/src/config/index.js` and `backend/ai-engine/config/settings.py` fail fast on startup if `INTERNAL_SERVICE_SECRET` (< 32 chars), `BETTER_AUTH_SECRET`, or `DATABASE_URL` are missing.
3. **Authentication & Cookie Hardening:** Better Auth (`src/auth/index.js`) enforces `HttpOnly`, `SameSite=lax`, `Secure` (in production), `cookieCache: { enabled: false }`, and `requireLocalEmailVerified` for OAuth account linking; `validateOAuthCallbackURL` (`src/utils/security.js`) prevents open redirects in `/api/auth/oauth/:provider`.
4. **Workspace & Resource RBAC:** `assertWriteWorkspacePermission` and `assertDestructiveWorkspacePermission` (`src/utils/rbac.js`) enforce `OWNER`, `ADMIN`, `MEMBER`, and read-only `VIEWER` boundaries across projects, research runs (`deleteRun`, `deleteAllRuns` requiring explicit workspaceId), plans, reports, citations, documents, and knowledge graph nodes/edges.
5. **Document Ingestion Hardening:** `documentValidator.js` and `DocumentParser` (`document_parser.py`) enforce 10 MB decoded size limits, filename sanitization, `%PDF-` magic-byte checks, 100-page PDF cap, `PK\x03\x04` OOXML verification, 250 ZIP entry cap, 25 MB / 50x decompression-ratio zip-bomb defense via streamed reads, and 30s parse timeout.
6. **Report Export Path Containment & HTML/PDF Escaping:** `ReportService.resolveContainedExportPath` and `ReportExportService` (`report_export_service.py`) validate realpath containment inside `storage/exports`, sanitize filenames, and escape HTML/XML before applying Markdown formatting.
7. **Outbound Scraping SSRF & Size Controls:** `direct_scrape_url` (`source_extraction_agent.py`) disables automatic redirects (`follow_redirects=False`), validates every redirect hop (max 3), enforces TLS (`verify=True`), verifies HTML/text `Content-Type`, and caps response bodies at 2 MB. `GitHubMCPClient` strictly regex-validates `owner`/`repo`.
8. **Prompt Injection Boundary Wrapping & Bounded Execution:** `llm_service.py` applies `sanitize_prompt_input`, `build_agent_messages` separates `SystemMessage` from `HumanMessage`, agents wrap untrusted content with `wrap_untrusted_content("<untrusted_...>")` (escaping inner closing tags), `tool_output` truncation caps results at 50k chars / 100 items, and `HARD_MAX_PASSES = 2` caps LangGraph iteration loops.
9. **XSS & Header Protections:** Express `securityHeaders()` and Next.js `next.config.js` configure `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and HSTS in production HTTPS; `MarkdownRenderer` calls `sanitizeMarkdownUrl()`.
10. **Log Redaction & Redis Rate Limiting:** `logger.js` / `logger.py` redact credentials (`Bearer`, PostgreSQL/Redis URLs, secret keys); `rateLimiter.js` uses `ioredis` with trusted `req.ip` (`trust proxy` explicitly configured).

---

## 10. Dependency and Supply-Chain Assessment

| Component | Scanner / Method | Result | Key Findings |
|---|---|---|---|
| **Node.js Backend** (`backend/node-server`) | `npm audit --json` (Lockfile verified) | **1 High** (110 prod deps) | `zod` `<4.6.6` (**GHSA-mrhx-c7xc-m3w5**, High DoS, CVSS 7.5). Fix: `zod@4.6.7`. See `HIGH-05`. |
| **Next.js Frontend** (`frontend`) | `npm audit --json` (Lockfile verified) | **16 total: 2 Critical, 4 High, 10 Moderate** (486 total deps) | `next` (`14.2.35`): Critical Windows RCE `GHSA-p293-qw3h-jr36`, Critical Image Opt RCE `GHSA-2xp9-vwfh-vxw4` & `GHSA-2464-fhr4-w9xw`, High SSRF/Middleware bypass/DoS. `cross-spawn` (Critical Windows cmd injection), `postcss`, `glob`, `eslint-config-next`. See `CRIT-02`. |
| **Python AI Engine** (`backend/ai-engine`) | `pip list --format=json` (`pip-audit` check) | **NOT VERIFIED** | `pip-audit` is not installed in `.venv` (`WARNING: Package(s) not found: pip-audit`). `requirements.txt` uses `>=` floor pins without a lockfile (`requirements.lock` / `uv.lock` absent). Observed key runtime versions: `fastapi==0.162.0`, `starlette==1.10.0`, `pydantic==2.14.2`, `langchain==1.4.7`, `langchain-core==1.7.3`, `langgraph==1.2.19`, `mcp==1.30.0`, `pypdf==6.21.4`, `python-docx==1.2.0`, `lxml==6.1.3`, `reportlab==5.1.0`, `httpx==0.28.1`, `uvicorn==0.54.0`. |

**Supply-Chain Recommendations:**
- Install/run `pip-audit` or `osv-scanner` against an exported pinned lockfile (`pip freeze > requirements.lock`) in CI.
- Pin exact versions in `backend/ai-engine/requirements.txt` or commit a hash-pinned lockfile for reproducible builds.

---

## 11. AI Agent, Prompt Injection and MCP Security Assessment

Mapped against **OWASP LLM Top 10 (2025)**, **OWASP Agentic Top 10 (2026)**, and **CSA MAESTRO**:

| Risk Category | Assessment | Key Observations |
|---|---|---|
| **LLM01 / ASI01 Prompt Injection & Goal Hijack** | **Controlled (Residual Risk)** | Agents enforce `SystemMessage`/`HumanMessage` role separation via `build_agent_messages`, regex filter jailbreak tokens (`sanitize_prompt_input`), and wrap external content in XML tags (`wrap_untrusted_content`) with breakout escaping. Regex filtering alone can be evaded via encoding/paraphrase (`LOW-04`). |
| **LLM02 / ASI02 Sensitive Data Disclosure & Tool Misuse** | **Low–Medium Risk** | `GapAnalysisAgent` follow-up search queries could leak fragments of private uploaded document content to Tavily/Exa (`LOW-04`). Tool outputs are bounded (`truncate_tool_output` = 50k chars / 100 list items). |
| **LLM06 / ASI03 Excessive Agency & MCP Permissions** | **Medium Risk** | All registered MCP tools except `firecrawl_crawl` (`requires_approval=True`) are read-only, and `mcp_router.validate_tool_input` validates JSON Schema. However, autonomous agent calls omit `user_id`/`workspace_role`, and DB lookup exceptions in `MCPManager.invoke_tool` fail open (`MED-01`). |
| **ASI04 Agentic Supply Chain / MCP Discovery** | **Low–Medium Risk** | Currently uses static built-in clients (`TavilyMCPClient`, `ExaMCPClient`, `FirecrawlMCPClient`, `GitHubMCPClient`) with schema hashing (`ToolDiscoveryService.compute_schema_hash`). `REMOTE_MCP_SERVERS` JSON from `.env.example` is not dynamically connected without client implementation, and `mcp/__init__.py` uses `exec()` for SDK bridging (`LOW-03`). |
| **ASI06 Memory & RAG Poisoning / Leakage** | **Critical / High Risk** | `MemoryService.searchMemories` & `MemoryRepository` allow cross-workspace memory reads (`CRIT-01`); `ClaimRepository.create_evidence` links un-matched evidence to arbitrary tenant `SourceSnapshot`s (`HIGH-01`); `project_id` is ignored in RAG chunk vector retrieval (`MED-02`). |
| **LLM10 Unbounded Consumption** | **Low Risk** | `HARD_MAX_PASSES = 2` limits LangGraph loops; research queries capped at 8 per pass; `max_extract = 8`; HTTP timeouts set on all external MCP clients (`15–30s`). |

---

## 12. Cross-Workspace and Data Isolation Assessment

| Resource | Node.js Access Check | AI Engine / DB Isolation | Verdict |
|---|---|---|---|
| **Workspaces & Members** | `requireWorkspaceMember` / `WorkspaceService` enforces owner + `ADMIN`/`OWNER` rules and all 4 roles | Scoped by `workspaceId` | **Secure** |
| **Research Projects** | `ProjectService.validateProjectAccess` (`VIEWER` blocked on mutations/deletes) | Scoped by `workspaceId` | **Secure** |
| **Research Runs & Plans** | `ResearchService.validateRunAccess`, `PlanService.validatePlanAccess`, `deleteAllRuns` explicit `workspaceId` | Scoped by `run_id` / `projectId` | **Secure** |
| **Research Reports & Exports** | `ReportService.validateReportAccess`, realpath export containment | Scoped by `report_id` / `storageKey` containment | **Secure** |
| **Documents & Vector Chunks** | `DocumentService.validateDocumentAccess`, `assertWriteWorkspacePermission` | `SourceRepository.search_similar_chunks` requires `workspace_id` or `run_id`, **ignores `project_id`** (`MED-02`); `ingest_document` doesn't cross-check `run_id` vs `workspace_id` (`MED-02`) | **Moderate Gap** |
| **Evidence & Claims** | `ResearchService.getRunEvidence` scopes by `runId` | `ClaimRepository.create_evidence` falls back to global `SELECT id FROM "SourceSnapshot" LIMIT 1` (`HIGH-01`) | **High Gap** |
| **Scoped Memories** | `MemoryService.validateMemoryAccess` lacks `VIEWER` block (`HIGH-02`); `searchMemories` lacks workspace/user verification and Prisma fallback lacks all tenant filters (`CRIT-01`) | `MemoryRepository.search_memories` & `list_memories` allow global unscoped queries (`CRIT-01`) | **Critical Gap** |
| **Knowledge Graph** | `KnowledgeGraphService` enforces RBAC except `syncCompletedRuns` empty-run fallback (`HIGH-02`) and `"ws_default_01"` bug in `createNode` (`MED-04`) | Scoped by `workspaceId` in node queries | **Moderate Gap** |
| **MCP Servers, Tools & Calls** | `MCPService.resolveAuthorizedWorkspace` restricts `executeTool` to `OWNER/ADMIN/MEMBER` | Autonomous agents bypass `user_id`/`workspace_role` (`MED-01`); DB lookup errors fail open (`MED-01`) | **Moderate Gap** |

---

## 13. Critical and High-Priority Issues

1. **`CRIT-01`:** Cross-workspace & cross-user memory leakage via unscoped `MemoryService.searchMemories` (including Prisma fallback) and `MemoryRepository.search_memories`.
2. **`CRIT-02`:** `next@14.2.35` Critical Windows RCE (`GHSA-p293-qw3h-jr36`), Image Optimization RCEs, and High SSRF/Middleware bypass advisories.
3. **`HIGH-01`:** Cross-tenant `SourceSnapshot` linkage via `SELECT id FROM "SourceSnapshot" LIMIT 1` in `ClaimRepository.create_evidence`.
4. **`HIGH-02`:** Read-only `VIEWER` role can create, edit, and delete `WORKSPACE`/`PROJECT` memories in `MemoryService` (and trigger KG auto-link writes in `syncCompletedRuns`).
5. **`HIGH-03`:** Process-local `RefreshJtiStore` loses replay tracking across restarts/instances, and `GET /api/auth/token/session` rotates tokens without consuming JTIs.
6. **`HIGH-04`:** Frontend `<a href={...}>` stored XSS sinks in `knowledge-base/page.jsx` (`activeNode.metadata.url`) and `reports/[reportId]/page.jsx` (`activeCitation.url`).
7. **`HIGH-05`:** `zod` High memory-exhaustion DoS vulnerability (`GHSA-mrhx-c7xc-m3w5`) in `backend/node-server`.

---

## 14. Recommended Remediation Order

| Priority | Action | Findings Resolved |
|---|---|---|
| **1 (Immediate)** | Enforce mandatory workspace/user isolation in `MemoryService.searchMemories` (Node + Prisma fallback) and fail-closed tenant checks in `MemoryRepository.search_memories` / `list_memories`. | `CRIT-01` |
| **2 (Immediate)** | Remove global `SELECT id FROM "SourceSnapshot" LIMIT 1` in `ClaimRepository.create_evidence`. | `HIGH-01` |
| **3 (Immediate)** | Enforce `assertWriteWorkspacePermission` / `assertDestructiveWorkspacePermission` in `MemoryService` and `KnowledgeGraphService.syncCompletedRuns`. | `HIGH-02` |
| **4 (Urgent)** | Wrap `activeNode.metadata.url` and `activeCitation.url` with `sanitizeMarkdownUrl()` and refine `userValidator.js` URL scheme checks. | `HIGH-04`, `MED-05` |
| **5 (Urgent)** | Upgrade `next` / `eslint-config-next` in `frontend/` and `zod` in `backend/node-server/`, and run `pip-audit` on Python `.venv`. | `CRIT-02`, `HIGH-05` |
| **6 (Short-Term)** | Back `RefreshJtiStore` with Redis and stop rotating refresh tokens inside `GET /api/auth/token/session`. | `HIGH-03` |
| **7 (Short-Term)** | Fail closed on `MCPManager` DB lookup errors, propagate `user_id` into autonomous agent MCP calls, implement `project_id` filtering + `run_id`/`workspace_id` validation in RAG, and fix `KnowledgeGraphService.createNode` `workspace.id`. | `MED-01`, `MED-02`, `MED-04` |
| **8 (Hardening)** | Strip IPv6 brackets / handle IPv4-mapped IPv6 in Node `security.js`, pin DNS resolution IPs in Python `direct_scrape_url`, sanitize production 5xx error responses & SSE errors, tighten production CSP, switch Redis rate-limiter TTL to atomic Lua, and bind AI Engine default `HOST` to `127.0.0.1`. | `MED-03`, `MED-04`, `MED-05`, `LOW-01`, `LOW-02`, `LOW-03`, `LOW-04` |

---

## 15. Security Testing and Regression Checklist

- [ ] **Memory Isolation:** `POST /api/memory/search` rejects foreign `workspaceId`/`projectId` (HTTP 403), restricts unscoped search to caller's workspaces/user, and preserves isolation when AI Engine is offline (Prisma fallback).
- [ ] **Memory RBAC:** `VIEWER` gets HTTP 403 on `POST /api/memory`, `PATCH /api/memory/:id`, `DELETE /api/memory/:id` (`WORKSPACE`/`PROJECT` scopes); `MEMBER` cannot delete another member's workspace memory.
- [ ] **Evidence Isolation:** `ClaimRepository.create_evidence(..., snapshot_id=None)` never attaches a `SourceSnapshot` from another workspace or run.
- [ ] **Auth Refresh Rotation:** Replaying a consumed `rf_refresh_token` after simulated server restart (Redis-backed store) returns 401 `REFRESH_TOKEN_REPLAY` and deletes DB session; concurrent `GET /api/auth/token/session` calls remain non-destructive.
- [ ] **Frontend XSS Links:** Rendering `javascript:alert(1)` in `activeNode.metadata.url` and `activeCitation.url` strips or neutralizes the link via `sanitizeMarkdownUrl()`.
- [ ] **MCP Fail-Closed & Agent RBAC:** DB failure in `MCPManager` returns `FORBIDDEN`; `MCPToolPermission(isAllowed=False)` denies agent tool calls when `user_id` is present on `ResearchState`.
- [ ] **RAG Project Isolation:** `POST /api/v1/rag/context` with `project_id` excludes chunks from sibling projects in the same workspace.
- [ ] **SSRF Unit Checks:** Node `isSafeUrl("http://[::1]/")` and `isSafeUrl("http://[::ffff:127.0.0.1]/")` return `false`; Python `direct_scrape_url` prevents DNS rebinding TOCTOU.
- [ ] **Dependency SCA:** `npm audit --omit=dev --audit-level=high` reports 0 vulnerabilities in `frontend` and `backend/node-server`; `pip-audit` passes on Python dependencies.

---

## 16. Areas Not Verified and Audit Limitations

1. **Python Dependency CVE Scanning (`NOT VERIFIED`):** `pip-audit` is not installed in `backend/ai-engine/.venv` (`Package(s) not found: pip-audit`), and no packages were installed during this audit-only phase. While installed package versions were inventoried via `pip list`, CVE matching against OSV/PyPI advisories remains unverified.
2. **Live Dynamic Exploitation & DAST (`NOT VERIFIED`):** Per audit rules, no destructive payloads, live OAuth/third-party API attacks (Google, GitHub, Groq, Hugging Face, Tavily, Exa, Firecrawl), or live network port scans were executed.
3. **Host/Cloud Deployment Configuration (`NOT VERIFIED`):** Production reverse-proxy settings (Nginx/Cloudflare/Vercel `X-Forwarded-For` vs `TRUST_PROXY`), Neon PostgreSQL database role privileges (RLS vs single owner role), and Redis network/TLS ACLs live outside the repository and were not inspected.
4. **Live `.env` Secrets (`NOT INSPECTED`):** Secret files (`.env`) were intentionally not read to prevent credential exposure; verification of production secret entropy and key rotation rests on `.env.example` and runtime schema checks (`config/index.js`, `settings.py`).

---

## 17. Final Security Assessment

ResearchForge has a well-structured security foundation across its authentication configuration, internal FastAPI service key verification, document parser defenses, XML prompt-boundary isolation, and primary RBAC helpers. Nevertheless, the application **should not be exposed to untrusted multi-tenant users in production** until the **Critical** (`CRIT-01`, `CRIT-02`) and **High** (`HIGH-01` through `HIGH-05`) findings—specifically cross-workspace memory search leakage, cross-tenant `SourceSnapshot` fallback linking, `VIEWER` role gaps on `MemoryService`, frontend `next` Critical RCE/SSRF packages, and unvalidated `href` XSS sinks—are remediated and covered by automated regression tests.

---
*End of Audit Report — Awaiting user review and explicit approval before beginning any remediation phase.*
