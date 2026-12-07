"""ResearchForge AI Engine - Research Claim & Evidence Repository.

Direct async repository for ResearchClaim, Evidence, and ClaimEvidence entities.
"""

from datetime import datetime, timezone
from typing import Optional, Dict, Any, List
from psycopg.rows import dict_row

from database.connection import db
from utils.id_generator import generate_cuid
from utils.logger import logger


class ClaimRepository:
    """Provides database operations for ResearchClaim, Evidence, and ClaimEvidence."""

    async def create_claim(
        self,
        run_id: str,
        claim: str,
        explanation: Optional[str] = None,
        confidence: Optional[float] = None,
        status: str = "PENDING",
    ) -> Dict[str, Any]:
        """Creates a new ResearchClaim record."""
        claim_id = generate_cuid("clm_")
        now = datetime.now(timezone.utc)

        query = """
            INSERT INTO "ResearchClaim" (
                id, claim, explanation, confidence, status, "runId", "createdAt", "updatedAt"
            )
            VALUES (%s, %s, %s, %s, %s::"VerificationStatus", %s, %s, %s)
            RETURNING id, claim, explanation, confidence, status, "runId", "createdAt", "updatedAt"
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(
                    query,
                    (claim_id, claim, explanation, confidence, status, run_id, now, now),
                )
                return await cur.fetchone()

    async def update_claim_status(
        self,
        claim_id: str,
        status: str,
        confidence: Optional[float] = None,
        explanation: Optional[str] = None,
    ) -> bool:
        """Updates claim verification status and confidence score."""
        now = datetime.now(timezone.utc)
        query = """
            UPDATE "ResearchClaim"
            SET status = %s::"VerificationStatus",
                confidence = COALESCE(%s, confidence),
                explanation = COALESCE(%s, explanation),
                "updatedAt" = %s
            WHERE id = %s
        """
        async with db.get_connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute(query, (status, confidence, explanation, now, claim_id))
                return cur.rowcount > 0

    async def bulk_update_claim_statuses(
        self,
        updates: List[tuple[str, str, Optional[float], Optional[str]]],
    ) -> int:
        """Batch-updates claim verification statuses inside a single DB connection/transaction."""
        if not updates:
            return 0
        now = datetime.now(timezone.utc)
        query = """
            UPDATE "ResearchClaim"
            SET status = %s::"VerificationStatus",
                confidence = COALESCE(%s, confidence),
                explanation = COALESCE(%s, explanation),
                "updatedAt" = %s
            WHERE id = %s
        """
        params = [
            (status, confidence, explanation, now, claim_id)
            for claim_id, status, confidence, explanation in updates
        ]
        async with db.get_connection() as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    await cur.executemany(query, params)
        return len(updates)

    async def _resolve_scoped_snapshot_id(
        self,
        snapshot_id: Optional[str],
        run_id: Optional[str],
        source_url: Optional[str],
        fallback_quote: str,
    ) -> str:
        """Resolves or creates a SourceSnapshot strictly scoped to the run's workspace."""
        from database.repositories.source_repository import source_repository

        if snapshot_id:
            if run_id:
                async with db.get_connection() as conn:
                    async with conn.cursor(row_factory=dict_row) as cur:
                        await cur.execute(
                            """
                            SELECT sn.id
                            FROM "SourceSnapshot" sn
                            JOIN "ResearchSource" s ON sn."sourceId" = s.id
                            JOIN "ResearchRun" rr ON rr.id = %s
                            JOIN "ResearchProject" rp ON rr."projectId" = rp.id
                            WHERE sn.id = %s AND s."workspaceId" = rp."workspaceId"
                            LIMIT 1
                            """,
                            (run_id, snapshot_id),
                        )
                        verified = await cur.fetchone()
                        if not verified:
                            raise ValueError(
                                f"Snapshot '{snapshot_id}' does not belong to run '{run_id}' workspace."
                            )
            return snapshot_id

        if not run_id:
            raise ValueError(
                "create_evidence requires either snapshot_id or run_id for tenant-isolated snapshot resolution."
            )

        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(
                    """
                    SELECT rp."workspaceId" AS "workspaceId"
                    FROM "ResearchRun" rr
                    JOIN "ResearchProject" rp ON rr."projectId" = rp.id
                    WHERE rr.id = %s
                    LIMIT 1
                    """,
                    (run_id,),
                )
                run_row = await cur.fetchone()
                if not run_row or not run_row.get("workspaceId"):
                    raise ValueError(
                        f"Cannot resolve workspace for run '{run_id}' when creating evidence."
                    )
                workspace_id = run_row["workspaceId"]

                if source_url:
                    _, canonical_hash, _ = source_repository.canonicalize_url(source_url)
                    await cur.execute(
                        """
                        SELECT sn.id
                        FROM "SourceSnapshot" sn
                        JOIN "ResearchSource" s ON sn."sourceId" = s.id
                        WHERE s."workspaceId" = %s AND s."canonicalUrlHash" = %s
                        ORDER BY sn."createdAt" DESC
                        LIMIT 1
                        """,
                        (workspace_id, canonical_hash),
                    )
                    url_snap = await cur.fetchone()
                    if url_snap:
                        return url_snap["id"]

                await cur.execute(
                    """
                    SELECT sn.id
                    FROM "SourceSnapshot" sn
                    JOIN "ResearchSource" s ON sn."sourceId" = s.id
                    JOIN "ResearchRunSource" rns ON rns."sourceId" = s.id
                    WHERE rns."runId" = %s AND s."workspaceId" = %s
                    ORDER BY sn."createdAt" DESC
                    LIMIT 1
                    """,
                    (run_id, workspace_id),
                )
                run_snap = await cur.fetchone()
                if run_snap:
                    return run_snap["id"]

        target_url = (source_url or "").strip() or f"run://{run_id}/extracted-evidence"
        db_src = await source_repository.get_or_create_source(
            workspace_id=workspace_id,
            url=target_url,
            title=target_url,
            source_type="WEB" if target_url.startswith(("http://", "https://")) else "DOCUMENT",
        )
        new_snap = await source_repository.create_snapshot(
            source_id=db_src["id"],
            extracted_text=fallback_quote or target_url,
            summary="Auto-created run-scoped evidence snapshot",
        )
        await source_repository.link_source_to_run(
            run_id=run_id,
            source_id=db_src["id"],
            snapshot_id=new_snap["id"],
            discovery_method="EVIDENCE_EXTRACTION",
        )
        return new_snap["id"]

    async def create_evidence(
        self,
        snapshot_id: Optional[str] = None,
        supporting_quote: Optional[str] = None,
        confidence: float = 0.5,
        location: Optional[str] = None,
        run_id: Optional[str] = None,
        content: Optional[str] = None,
        quality_score: Optional[float] = None,
        source_url: Optional[str] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        """Creates an Evidence snippet linked to a tenant-verified SourceSnapshot."""
        actual_quote = supporting_quote or content or ""
        evidence_id = generate_cuid("evi_")
        now = datetime.now(timezone.utc)

        resolved_snapshot_id = await self._resolve_scoped_snapshot_id(
            snapshot_id=snapshot_id,
            run_id=run_id,
            source_url=source_url,
            fallback_quote=actual_quote,
        )

        query = """
            INSERT INTO "Evidence" (
                id, "supportingQuote", location, confidence, "snapshotId", "createdAt"
            )
            VALUES (%s, %s, %s, %s, %s, %s)
            RETURNING id, "supportingQuote", location, confidence, "snapshotId", "createdAt"
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(
                    query,
                    (evidence_id, actual_quote, location, confidence, resolved_snapshot_id, now),
                )
                return await cur.fetchone()

    async def link_claim_evidence(
        self,
        claim_id: str,
        evidence_id: str,
        relationship: str = "SUPPORTS",
        explanation: Optional[str] = None,
        confidence: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Creates a ClaimEvidence join record linking claim and evidence."""
        link_id = generate_cuid("cle_")
        now = datetime.now(timezone.utc)

        query = """
            INSERT INTO "ClaimEvidence" (
                id, "claimId", "evidenceId", relationship, explanation, confidence, "createdAt"
            )
            VALUES (%s, %s, %s, %s::"EvidenceRelationship", %s, %s, %s)
            ON CONFLICT ("claimId", "evidenceId") DO UPDATE
            SET relationship = EXCLUDED.relationship,
                explanation = COALESCE(EXCLUDED.explanation, "ClaimEvidence".explanation),
                confidence = COALESCE(EXCLUDED.confidence, "ClaimEvidence".confidence)
            RETURNING id, "claimId", "evidenceId", relationship, explanation, confidence, "createdAt"
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(
                    query,
                    (link_id, claim_id, evidence_id, relationship, explanation, confidence, now),
                )
                return await cur.fetchone()

    async def get_claims_with_evidence(self, run_id: str) -> List[Dict[str, Any]]:
        """Fetches all claims for a run with their linked evidence passages."""
        claims_query = """
            SELECT id, claim, explanation, confidence, status, "runId", "createdAt", "updatedAt"
            FROM "ResearchClaim"
            WHERE "runId" = %s
            ORDER BY "createdAt" ASC
        """
        evidence_query = """
            SELECT ce.id AS "linkId", ce."claimId", ce.relationship, ce.confidence AS "linkConfidence",
                   e.id AS "evidenceId", e."supportingQuote", e.location,
                   s.id AS "sourceId", s.url AS "sourceUrl", s.title AS "sourceTitle"
            FROM "ClaimEvidence" ce
            JOIN "Evidence" e ON ce."evidenceId" = e.id
            JOIN "SourceSnapshot" sn ON e."snapshotId" = sn.id
            JOIN "ResearchSource" s ON sn."sourceId" = s.id
            WHERE ce."claimId" = ANY(%s)
        """
        async with db.get_connection() as conn:
            async with conn.cursor(row_factory=dict_row) as cur:
                await cur.execute(claims_query, (run_id,))
                claims = await cur.fetchall()

                if not claims:
                    return []

                claim_ids = [c["id"] for c in claims]
                await cur.execute(evidence_query, (claim_ids,))
                evidence_list = await cur.fetchall()

                evidence_map: Dict[str, List[Dict[str, Any]]] = {}
                for ev in evidence_list:
                    evidence_map.setdefault(ev["claimId"], []).append(ev)

                for claim_item in claims:
                    claim_item["evidence"] = evidence_map.get(claim_item["id"], [])

                return claims


# Global claim repository instance
claim_repository = ClaimRepository()
