from sentence_transformers import CrossEncoder
from .schemas import SearchResult

_RERANKER: CrossEncoder | None = None


def get_reranker() -> CrossEncoder:
    global _RERANKER
    if _RERANKER is None:
        # 최초 1회 실행 시 HuggingFace에서 약 2.2GB 모델 자동 다운로드 (이후 캐시)
        _RERANKER = CrossEncoder("BAAI/bge-reranker-v2-m3", device="cpu")
    return _RERANKER


def rerank_results(
    query: str,
    candidates: list[SearchResult],
    top_k: int = 5,
) -> list[SearchResult]:
    if not candidates:
        return []

    # TODO 1: CrossEncoder.predict()에 넣을 (질문, 문서본문) 튜플 리스트 생성
    # 힌트: [(query, item.content) for item in candidates]
    pairs = [(query, item.content) for item in candidates]

    scores = get_reranker().predict(pairs)
    for item, score in zip(candidates, scores):
        item.rerank_score = float(score)

    # TODO 2: rerank_score가 높은 순(내림차순)으로 정렬 후 상위 top_k개 반환
    # 힌트: sorted(candidates, key=lambda x: ..., reverse=True)[:top_k]
    return sorted(candidates, key=lambda x: x.rerank_score, reverse=True)[:top_k]
