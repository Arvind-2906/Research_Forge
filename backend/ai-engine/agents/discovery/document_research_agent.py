"""ResearchForge AI Engine - Document Research Agent.

Retrieves and analyzes internal workspace documents and vector chunks.
"""

from typing import List, Dict, Any, Optional
from pydantic import BaseModel, Field

from embeddings.embedding_service import embedding_service
from database.repositories import source_repository, event_repository
from utils.logger import logger


class DocumentChunkResult(BaseModel):
    chunk_id: str
    snapshot_id: str = ""
    source_id: str
    source_url: str = ""
    source_title: str = ""
    content: str
    distance: float
    similarity: float = 0.0
    metadata: Dict[str, Any] = Field(default_factory=dict)


class DocumentResearchOutput(BaseModel):
    total_chunks: int
    chunks: List[DocumentChunkResult]


class DocumentResearchAgent:
    """Agent that retrieves and analyzes internal workspace document assets."""

    async def run(
        self,
        run_id: str,
        query: str,
        workspace_id: Optional[str] = None,
        limit: int = 5,
    ) -> DocumentResearchOutput:
        """Embeds the query and performs vector similarity search across run-scoped or workspace chunks."""
        logger.info(f"[DocumentResearchAgent] Searching documents for run {run_id}, query '{query[:60]}'")
        if not workspace_id and not run_id:
            logger.info("[DocumentResearchAgent] No workspace_id or run_id provided; skipping document chunk retrieval")
            return DocumentResearchOutput(total_chunks=0, chunks=[])

        try:
            # 0. Fast-skip expensive query embedding when workspace/run has no ingested document chunks
            if not await source_repository.has_any_chunks(workspace_id=workspace_id, run_id=run_id):
                logger.info(f"[DocumentResearchAgent] No embedded document chunks exist for run {run_id}; skipping embed_query.")
                return DocumentResearchOutput(total_chunks=0, chunks=[])

            # 1. Embed search query into 384-d vector
            vector = await embedding_service.embed_query(query)

            # 2. Prefer run-scoped uploaded documents first (min_similarity=0.0 so explicitly attached docs always surface),
            # then supplement from workspace documents if none are attached to this run
            chunks = []
            if run_id:
                chunks = await source_repository.search_similar_chunks(
                    query_embedding=vector,
                    run_id=run_id,
                    workspace_id=workspace_id,
                    top_k=limit,
                    min_similarity=0.0,
                )
            if not chunks and workspace_id:
                chunks = await source_repository.search_similar_chunks(
                    query_embedding=vector,
                    workspace_id=workspace_id,
                    top_k=limit,
                )

            results = [
                DocumentChunkResult(
                    chunk_id=c["id"],
                    snapshot_id=c.get("snapshotId", "") or "",
                    source_id=c.get("sourceId", ""),
                    source_url=c.get("sourceUrl", ""),
                    source_title=c.get("sourceTitle") or "Uploaded Document",
                    content=c.get("content", ""),
                    distance=float(1.0 - float(c.get("similarity", 0.0))),
                    similarity=float(c.get("similarity", 0.0)),
                    metadata=c.get("metadata") or {},
                )
                for c in chunks
            ]

            if results:
                await event_repository.create_event(
                    run_id=run_id,
                    event_type="DOCUMENTS_RETRIEVED",
                    message=f"Retrieved {len(results)} relevant document chunks from workspace knowledge",
                    agent_name="DocumentResearchAgent",
                    payload={"chunk_count": len(results)},
                )

            return DocumentResearchOutput(total_chunks=len(results), chunks=results)

        except Exception as e:
            logger.warning(f"[DocumentResearchAgent] Document search error: {e}")
            return DocumentResearchOutput(total_chunks=0, chunks=[])


document_research_agent = DocumentResearchAgent()

