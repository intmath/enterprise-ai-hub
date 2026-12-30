from abc import ABC, abstractmethod
from .schemas import AccessFilter, DocumentChunk, SearchResult


class BaseRetriever(ABC):
    """검색 엔진 교체/병행(OpenSearch, Qdrant 등)을 위한 추상 인터페이스"""

    @abstractmethod
    def ensure_initialized(self) -> None:
        """인덱스/컬렉션 및 검색 파이프라인 초기 생성"""

    @abstractmethod
    def delete_by_doc_id(self, doc_id: str) -> int:
        """문서 수정/삭제 시 기존 청크 일괄 삭제"""

    @abstractmethod
    def upsert_chunks(self, chunks: list[DocumentChunk]) -> int:
        """청크 리스트 색인"""

    @abstractmethod
    def hybrid_search(
        self,
        query: str,
        query_vector: list[float],
        access_filter: AccessFilter,
        top_k: int = 20,
    ) -> list[SearchResult]:
        """RBAC 필터가 적용된 하이브리드 검색"""
