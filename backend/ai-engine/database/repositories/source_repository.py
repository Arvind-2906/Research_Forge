"""ResearchForge AI Engine - Research Source & Vector Chunk Repository.

Direct async repository for ResearchSource, SourceSnapshot, ResearchRunSource,
and SourceChunk with 384-dimensional pgvector cosine similarity search.
"""

import json
import hashlib
import numpy as np
from datetime import datetime, timezone
from typing import Optional, Dict, Any, List
from urllib.parse import urlparse
from psycopg.rows import dict_row

from database.connection import db
from utils.id_generator import generate_cuid
from utils.logger import logger


class SourceRepository:
    """Provides database operations for ResearchSource, SourceSnapshot, and SourceChunk."""

    @staticmethod
    def canonicalize_url(url: str) -> tuple[str, str, str]:
        """Returns (canonical_url, canonical_url_hash, domain)."""
        parsed = urlparse(url.strip())
        domain = (parsed.netloc or "").lower()
        path = parsed.path.rstrip("/")
        canonical = f"{parsed.scheme.lower()}://{domain}{path}"
        if parsed.query:
            canonical += f"?{parsed.query}"
        url_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        return canonical, url_hash, domain

    async def get_or_create_source(
        self,
        workspace_id: str,
        url: str,
        title: Optional[str] = None,
        author: Optional[str] = None,
        source_type: str = "WEB",
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Creates or gets an existing ResearchSource in the workspace."""
        canonical_url, canonical_hash, domain = self.canonicalize_url(url)
        source_id = generate_cuid("src_")
        now = datetime.now(timezone.utc)
        metadata_json = json.dumps(metadata) if metadata is not None else None

        query = """
            INSERT INTO "ResearchSource" (
                id, url, "canonicalUrl", "canonicalUrlHash", title, domain, author,
                "sourceType", status, metadata, "workspaceId", "createdAt", "updatedAt"
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s::"SourceType", 'DISCOVERED'::"SourceStatus", %s::jsonb, %s, %s, %s)
            ON CONFLICT ("workspaceId", "canonicalUrlHash") DO UPDATE
            SET title = COALESCE(EXCLUDED.title, "ResearchSource".title),
                "lastAccessedAt" = %s,
                "updatedAt" = %s
            RETURNING id, url, "canonicalUrl", "canonicalUrlHash", title, domain, author,
                      "sourceType", status, metadata, "workspaceId", "createdAt", "updatedAt"
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(
                    query,
                    (
                        source_id,
                        url,
                        canonical_url,
                        canonical_hash,
                        title,
                        domain,
                        author,
                        source_type,
                        metadata_json,
                        workspace_id,
                        now,
                        now,
                        now,
                        now,
                    ),
                )
                return await cur.fetchone()

    async def link_source_to_run(
        self,
        run_id: str,
        source_id: str,
        snapshot_id: Optional[str] = None,
        discovery_method: Optional[str] = None,
        relevance_score: Optional[float] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        """Associates a ResearchSource with a ResearchRun."""
        link_id = generate_cuid("rns_")
        now = datetime.now(timezone.utc)

        query = """
            INSERT INTO "ResearchRunSource" (
                id, "runId", "sourceId", "snapshotId", "discoveryMethod", "relevanceScore", "createdAt"
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT ("runId", "sourceId") DO UPDATE
            SET "snapshotId" = COALESCE(EXCLUDED."snapshotId", "ResearchRunSource"."snapshotId"),
                "relevanceScore" = COALESCE(EXCLUDED."relevanceScore", "ResearchRunSource"."relevanceScore")
            RETURNING id, "runId", "sourceId", "snapshotId", "discoveryMethod", "relevanceScore", "createdAt"
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(
                    query,
                    (link_id, run_id, source_id, snapshot_id, discovery_method, relevance_score, now),
                )
                return await cur.fetchone()

    async def create_snapshot(
        self,
        source_id: str,
        extracted_text: Optional[str] = None,
        summary: Optional[str] = None,
        extraction_metadata: Optional[Dict[str, Any]] = None,
        content: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        """Creates a versioned text snapshot of the source."""
        actual_text = extracted_text or content or ""
        actual_meta = extraction_metadata or metadata or {}
        snapshot_id = generate_cuid("snp_")
        now = datetime.now(timezone.utc)
        content_hash = hashlib.sha256(actual_text.encode("utf-8")).hexdigest()
        meta_json = json.dumps(actual_meta) if actual_meta else None

        query = """
            INSERT INTO "SourceSnapshot" (
                id, version, "contentHash", "extractedText", summary,
                "extractionMetadata", "fetchedAt", "createdAt", "sourceId"
            )
            VALUES (
                %s,
                COALESCE((SELECT MAX(version) FROM "SourceSnapshot" WHERE "sourceId" = %s), 0) + 1,
                %s,
                %s,
                %s,
                %s::jsonb,
                %s,
                %s,
                %s
            )
            RETURNING id, version, "contentHash", "extractedText", summary, "fetchedAt", "sourceId"
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(
                    query,
                    (snapshot_id, source_id, content_hash, actual_text, summary, meta_json, now, now, source_id),
                )
                return await cur.fetchone()

    link_run_source = link_source_to_run

    async def bulk_upsert_and_link_sources(
        self,
        workspace_id: str,
        run_id: str,
        sources: List[Dict[str, Any]],
        discovery_method: str = "WEB_SEARCH",
    ) -> int:
        """Batch-upserts discovered ResearchSources and links them to a run in 2 vectorized SQL queries."""
        if not workspace_id or not run_id or not sources:
            return 0

        deduped_by_hash: Dict[str, Dict[str, Any]] = {}
        for s in sources:
            raw_url = (s.get("url") or "").strip()
            if not raw_url:
                continue
            canonical_url, canonical_hash, domain = self.canonicalize_url(raw_url)
            if canonical_hash not in deduped_by_hash:
                deduped_by_hash[canonical_hash] = {
                    "id": generate_cuid("src_"),
                    "url": raw_url,
                    "canonical_url": canonical_url,
                    "canonical_hash": canonical_hash,
                    "domain": domain,
                    "title": s.get("title"),
                    "author": s.get("author"),
                    "source_type": s.get("source_type") or "WEB",
                    "metadata_json": json.dumps(s.get("metadata")) if s.get("metadata") is not None else None,
                    "relevance_score": s.get("score"),
                }

        if not deduped_by_hash:
            return 0

        items = list(deduped_by_hash.values())
        now = datetime.now(timezone.utc)

        upsert_query = """
            WITH input_rows AS (
                SELECT * FROM UNNEST(
                    %s::text[], %s::text[], %s::text[], %s::text[], %s::text[],
                    %s::text[], %s::text[], %s::text[], %s::text[]
                ) AS t(id, url, canonical_url, canonical_hash, title, domain, author, source_type, metadata_text)
            )
            INSERT INTO "ResearchSource" (
                id, url, "canonicalUrl", "canonicalUrlHash", title, domain, author,
                "sourceType", status, metadata, "workspaceId", "createdAt", "updatedAt"
            )
            SELECT
                r.id, r.url, r.canonical_url, r.canonical_hash, r.title, r.domain, r.author,
                r.source_type::"SourceType", 'DISCOVERED'::"SourceStatus",
                CASE WHEN r.metadata_text IS NULL THEN NULL ELSE r.metadata_text::jsonb END,
                %s, %s, %s
            FROM input_rows r
            ON CONFLICT ("workspaceId", "canonicalUrlHash") DO UPDATE
            SET title = COALESCE(EXCLUDED.title, "ResearchSource".title),
                "lastAccessedAt" = %s,
                "updatedAt" = %s
            RETURNING id, "canonicalUrlHash"
        """

        link_query = """
            INSERT INTO "ResearchRunSource" (
                id, "runId", "sourceId", "snapshotId", "discoveryMethod", "relevanceScore", "createdAt"
            )
            SELECT
                t.id, %s, t.source_id, NULL, %s, t.score, %s
            FROM UNNEST(%s::text[], %s::text[], %s::double precision[]) AS t(id, source_id, score)
            ON CONFLICT ("runId", "sourceId") DO UPDATE
            SET "relevanceScore" = COALESCE(EXCLUDED."relevanceScore", "ResearchRunSource"."relevanceScore")
        """

        async with db.get_connection() as conn:
            async with conn.transaction():
                async with conn.cursor(row_factory=dict_row) as cur:
                    await cur.execute(
                        upsert_query,
                        (
                            [i["id"] for i in items],
                            [i["url"] for i in items],
                            [i["canonical_url"] for i in items],
                            [i["canonical_hash"] for i in items],
                            [i["title"] for i in items],
                            [i["domain"] for i in items],
                            [i["author"] for i in items],
                            [i["source_type"] for i in items],
                            [i["metadata_json"] for i in items],
                            workspace_id,
                            now,
                            now,
                            now,
                            now,
                        ),
                    )
                    returned_rows = await cur.fetchall()
                    id_by_hash = {r["canonicalUrlHash"]: r["id"] for r in returned_rows}

                    link_ids: List[str] = []
                    source_ids: List[str] = []
                    scores: List[Optional[float]] = []
                    for i in items:
                        sid = id_by_hash.get(i["canonical_hash"])
                        if not sid:
                            continue
                        link_ids.append(generate_cuid("rns_"))
                        source_ids.append(sid)
                        raw_sc = i["relevance_score"]
                        scores.append(float(raw_sc) if raw_sc is not None else None)

                    if source_ids:
                        await cur.execute(
                            link_query,
                            (run_id, discovery_method, now, link_ids, source_ids, scores),
                        )
                    return len(source_ids)

    async def create_chunk(
        self,
        snapshot_id: str,
        chunk_index: int,
        content: str,
        embedding: Optional[List[float]] = None,
        token_count: Optional[int] = None,
        embedding_model: str = "BAAI/bge-small-en-v1.5",
        metadata: Optional[Dict[str, Any]] = None,
        content_hash: Optional[str] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        """Inserts a single chunk with its 384-dimensional pgvector embedding."""
        chunk_id = generate_cuid("chk_")
        now = datetime.now(timezone.utc)
        content_hash = content_hash or hashlib.sha256(content.encode("utf-8")).hexdigest()
        metadata_json = json.dumps(metadata) if metadata is not None else None
        embedding_val = np.array(embedding, dtype=np.float32) if embedding is not None else None

        query = """
            INSERT INTO "SourceChunk" (
                id, "chunkIndex", content, "contentHash", "tokenCount", metadata,
                "embeddingModel", "embeddedAt", embedding, "createdAt", "snapshotId"
            )
            VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s)
            RETURNING id, "snapshotId", "chunkIndex", content, "tokenCount", "embeddingModel", "createdAt"
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(
                    query,
                    (
                        chunk_id,
                        chunk_index,
                        content,
                        content_hash,
                        token_count,
                        metadata_json,
                        embedding_model,
                        now if embedding is not None else None,
                        embedding_val,
                        now,
                        snapshot_id,
                    ),
                )
                return await cur.fetchone()

    async def has_any_chunks(
        self,
        workspace_id: Optional[str] = None,
        run_id: Optional[str] = None,
    ) -> bool:
        """Fast existence check to avoid embedding queries when no workspace/run document chunks exist."""
        norm_ws = (workspace_id or "").strip() or None
        norm_run = (run_id or "").strip() or None
        if not norm_ws and not norm_run:
            return False

        if norm_ws:
            query = """
                SELECT 1
                FROM "SourceChunk" c
                JOIN "SourceSnapshot" sn ON c."snapshotId" = sn.id
                JOIN "ResearchSource" s ON sn."sourceId" = s.id
                WHERE c.embedding IS NOT NULL
                  AND s."workspaceId" = %s
                LIMIT 1
            """
            params = (norm_ws,)
        else:
            query = """
                SELECT 1
                FROM "SourceChunk" c
                JOIN "SourceSnapshot" sn ON c."snapshotId" = sn.id
                JOIN "ResearchSource" s ON sn."sourceId" = s.id
                JOIN "ResearchRunSource" rns ON s.id = rns."sourceId"
                WHERE c.embedding IS NOT NULL
                  AND rns."runId" = %s
                LIMIT 1
            """
            params = (norm_run,)

        async with db.get_connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute(query, params)
                return (await cur.fetchone()) is not None

    async def search_similar_chunks(
        self,
        query_embedding: List[float],
        run_id: Optional[str] = None,
        workspace_id: Optional[str] = None,
        project_id: Optional[str] = None,
        top_k: int = 5,
        min_similarity: float = 0.2,
    ) -> List[Dict[str, Any]]:
        """Performs tenant-isolated cosine vector similarity search against 384-d SourceChunk embeddings."""
        normalized_run_id = (run_id or "").strip() or None
        normalized_workspace_id = (workspace_id or "").strip() or None
        normalized_project_id = (project_id or "").strip() or None
        if not normalized_run_id and not normalized_workspace_id:
            raise ValueError("search_similar_chunks requires a non-empty workspace_id or run_id.")

        embedding_val = np.array(query_embedding, dtype=np.float32)
        conditions = ["c.embedding IS NOT NULL"]
        params: List[Any] = [embedding_val]
        join_clauses = [
            'JOIN "SourceSnapshot" sn ON c."snapshotId" = sn.id',
            'JOIN "ResearchSource" s ON sn."sourceId" = s.id',
        ]

        if normalized_run_id:
            join_clauses.append('JOIN "ResearchRunSource" rns ON s.id = rns."sourceId"')
            join_clauses.append('JOIN "ResearchRun" rr ON rns."runId" = rr.id')
            join_clauses.append('JOIN "ResearchProject" rp ON rr."projectId" = rp.id')
            conditions.append('rns."runId" = %s')
            params.append(normalized_run_id)
            if normalized_workspace_id:
                conditions.append('rp."workspaceId" = %s')
                params.append(normalized_workspace_id)
            if normalized_project_id:
                conditions.append('rr."projectId" = %s')
                params.append(normalized_project_id)
        elif normalized_project_id:
            conditions.append(
                '('
                's.metadata->>\'project_id\' = %s '
                'OR EXISTS ('
                'SELECT 1 FROM "ResearchRunSource" rns_p '
                'JOIN "ResearchRun" rr_p ON rns_p."runId" = rr_p.id '
                'WHERE rns_p."sourceId" = s.id AND rr_p."projectId" = %s'
                ')'
                ')'
            )
            params.extend([normalized_project_id, normalized_project_id])

        if normalized_workspace_id:
            conditions.append('s."workspaceId" = %s')
            params.append(normalized_workspace_id)

        params.extend([embedding_val, min_similarity, top_k])

        query = f"""
            SELECT c.id, c."snapshotId", c."chunkIndex", c.content, c."tokenCount", c.metadata,
                   s.id AS "sourceId", s.url AS "sourceUrl", s.title AS "sourceTitle",
                   (1 - (c.embedding <=> %s)) AS similarity
            FROM "SourceChunk" c
            {" ".join(join_clauses)}
            WHERE {" AND ".join(conditions)}
              AND (1 - (c.embedding <=> %s)) >= %s
            ORDER BY similarity DESC
            LIMIT %s
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                if normalized_run_id and normalized_workspace_id:
                    await cur.execute(
                        """
                        SELECT rp."workspaceId" AS "workspaceId"
                        FROM "ResearchRun" rr
                        JOIN "ResearchProject" rp ON rr."projectId" = rp.id
                        WHERE rr.id = %s
                        LIMIT 1
                        """,
                        (normalized_run_id,),
                    )
                    run_row = await cur.fetchone()
                    if run_row and run_row.get("workspaceId") != normalized_workspace_id:
                        raise ValueError("Run does not belong to the requested workspace.")

                await cur.execute(query, params)
                return await cur.fetchall()

    async def get_sources_by_run(self, run_id: str) -> List[Dict[str, Any]]:
        """Retrieves all ResearchSource records linked to a run or its report citations."""
        query = """
            SELECT DISTINCT s.id, s.url, s."canonicalUrl", s.title, s.author,
                   s."sourceType", s.domain, s.metadata, s."createdAt"
            FROM "ResearchSource" s
            LEFT JOIN "ResearchRunSource" rns ON s.id = rns."sourceId" AND rns."runId" = %s
            LEFT JOIN "SourceSnapshot" sn ON s.id = sn."sourceId"
            LEFT JOIN "Evidence" ev ON sn.id = ev."snapshotId"
            LEFT JOIN "ClaimEvidence" ce ON ev.id = ce."evidenceId"
            LEFT JOIN "ResearchClaim" rc ON ce."claimId" = rc.id AND rc."runId" = %s
            WHERE rns."runId" = %s OR rc."runId" = %s
            ORDER BY s."createdAt" DESC
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(query, (run_id, run_id, run_id, run_id))
                return await cur.fetchall()


# Global source repository instance
source_repository = SourceRepository()
