## ResearchForge Architecture and Optimization Guidelines

### Project Architecture

ResearchForge uses the following architecture:

- Frontend: React-based application.
- Node Backend: Node.js and Express.js.
- AI Engine: Python, LangGraph and MCP client integrations.
- Database: Neon PostgreSQL with pgvector.
- ORM: Prisma with Prisma Migrate.
- Cache: Redis.
- Validation: Zod.
- Authentication: Better Auth with Google and GitHub OAuth.
- AI Providers: Groq and Hugging Face.

### Optimization Requirements

1. Node.js Backend
   - Optimize API response times.
   - Avoid unnecessary database calls.
   - Improve asynchronous execution.
   - Identify redundant middleware and repeated logic.
   - Review connection and resource management.

2. Python AI Engine
   - Optimize LangGraph execution.
   - Avoid unnecessary LLM calls.
   - Improve concurrency where safe.
   - Reduce redundant processing and memory usage.
   - Optimize MCP tool execution overhead.

3. Database
   - Review Prisma queries.
   - Identify N+1 queries.
   - Review PostgreSQL indexing.
   - Optimize pgvector similarity searches.
   - Avoid unnecessary database round trips.

4. Redis
   - Identify suitable caching opportunities.
   - Review cache invalidation.
   - Avoid duplicate cache operations.

5. Frontend
   - Reduce unnecessary React re-renders.
   - Optimize API requests.
   - Review bundle size.
   - Avoid unnecessary dependencies.

### Strict Architectural Constraints

- Never introduce Kubernetes.
- Preserve the existing Docker Compose deployment approach.
- Do not replace Prisma with another ORM.
- Do not replace Neon PostgreSQL.
- Do not introduce a separate SQL migration manager.
- Do not replace LangGraph or MCP architecture.
- Do not introduce Gemini models or APIs.
- Preserve existing Groq and Hugging Face integrations.
- Preserve authentication, RBAC and existing API contracts.

### Optimization Workflow

1. Inspect the existing implementation.
2. Identify actual performance bottlenecks.
3. Establish a measurable baseline.
4. Prepare a prioritized optimization report.
5. Explain proposed modifications.
6. Wait for approval before substantial code modifications.
7. Implement targeted changes.
8. Run relevant tests and benchmarks.
9. Compare before-and-after results.
10. Report remaining issues and trade-offs.

Never perform a complete architectural rewrite for a local optimization problem.