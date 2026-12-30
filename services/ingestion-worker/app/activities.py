import os
import psycopg
from temporalio import activity

from packages.rag_core.chunker import build_chunks_from_file, compute_sha256
from packages.rag_core.embedder import embed_texts
from packages.rag_core.opensearch_store import OpenSearchRetriever
from .models import IngestionRequest

DB_URI = os.getenv(
    "POSTGRES_URL",
    "postgresql://agent_user:agent_pass@localhost:5432/enterprise_agent",
)
OPENSEARCH_HOST = os.getenv("OPENSEARCH_HOST", "http://localhost:9200")


def init_documents_table() -> None:
    """PostgreSQL에 문서 메타/승인 상태 테이블 생성 (멱등)"""
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS documents (
                doc_id TEXT PRIMARY KEY,
                workflow_id TEXT NOT NULL,
                file_path TEXT NOT NULL,
                file_hash TEXT,
                department TEXT NOT NULL,
                security_level TEXT NOT NULL,
                status TEXT NOT NULL,
                chunk_count INTEGER DEFAULT 0,
                uploaded_by TEXT DEFAULT 'system',
                reviewer TEXT,
                review_reason TEXT,
                updated_at TIMESTAMPTZ DEFAULT NOW()
            );
        """)


@activity.defn
async def update_doc_status(
    doc_id: str,
    workflow_id: str,
    file_path: str,
    department: str,
    security_level: str,
    status: str,
    file_hash: str = "",
    chunk_count: int = 0,
    uploaded_by: str = "system",
    reviewer: str | None = None,
    review_reason: str | None = None,
) -> None:
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        conn.execute(
            """
            INSERT INTO documents (
                doc_id, workflow_id, file_path, file_hash, department,
                security_level, status, chunk_count, uploaded_by, reviewer, review_reason, updated_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())
            ON CONFLICT (doc_id) DO UPDATE SET
                workflow_id = EXCLUDED.workflow_id,
                file_path = EXCLUDED.file_path,
                file_hash = COALESCE(NULLIF(EXCLUDED.file_hash, ''), documents.file_hash),
                department = EXCLUDED.department,
                security_level = EXCLUDED.security_level,
                status = EXCLUDED.status,
                chunk_count = EXCLUDED.chunk_count,
                reviewer = COALESCE(EXCLUDED.reviewer, documents.reviewer),
                review_reason = COALESCE(EXCLUDED.review_reason, documents.review_reason),
                updated_at = NOW();
            """,
            (
                doc_id, workflow_id, file_path, file_hash, department,
                security_level, status, chunk_count, uploaded_by, reviewer, review_reason,
            ),
        )


@activity.defn
async def parse_and_validate_file(req: IngestionRequest) -> dict:
    """1단계: 파일 해시 계산 및 파싱/청킹 사전 검증"""
    file_hash = compute_sha256(req.file_path)
    chunks = build_chunks_from_file(
        file_path=req.file_path,
        doc_id=req.doc_id,
        department=req.department,
        security_level=req.security_level,
    )
    return {"file_hash": file_hash, "chunk_count": len(chunks)}


@activity.defn
async def embed_and_index_document(req: IngestionRequest) -> int:
    """2단계: 기존 청크 정리 -> BGE-M3 임베딩 -> OpenSearch 색인 (멱등성 보장)"""
    store = OpenSearchRetriever(host=OPENSEARCH_HOST)
    store.ensure_initialized()

    chunks = build_chunks_from_file(
        file_path=req.file_path,
        doc_id=req.doc_id,
        department=req.department,
        security_level=req.security_level,
    )
    vectors = embed_texts([c.content for c in chunks])
    for chunk, vec in zip(chunks, vectors):
        chunk.embedding = vec

    # 문서 수정 시 유령 청크 방지를 위해 doc_id 기준 기존 청크 삭제 후 색인
    store.delete_by_doc_id(req.doc_id)
    indexed = store.upsert_chunks(chunks)
    return indexed


@activity.defn
async def rollback_document_index(doc_id: str) -> int:
    """Saga 보상 트랜잭션: 색인 중 장애 시 부분 데이터 정리"""
    store = OpenSearchRetriever(host=OPENSEARCH_HOST)
    return store.delete_by_doc_id(doc_id)
