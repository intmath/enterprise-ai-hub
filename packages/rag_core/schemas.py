from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field

Department = Literal["admin", "policy", "hr"]
SecurityLevel = Literal["public", "internal", "confidential"]


class DocumentChunk(BaseModel):
    doc_id: str
    chunk_id: str
    chunk_index: int
    file_hash: str
    department: Department
    security_level: SecurityLevel = "internal"
    title: str
    section: str = "본문"
    page: int = 1
    content: str
    updated_at: str = Field(default_factory=lambda: datetime.utcnow().isoformat())
    embedding: list[float] | None = None


class AccessFilter(BaseModel):
    """검색 시점에 강제 적용되는 RBAC 접근 권한 필터"""
    allowed_departments: list[Department]
    allowed_security_levels: list[SecurityLevel] = ["public", "internal"]


class SearchResult(BaseModel):
    chunk_id: str
    doc_id: str
    title: str
    section: str
    page: int
    department: str
    security_level: str
    content: str
    score: float
    rerank_score: float | None = None
