from sentence_transformers import SentenceTransformer

_MODEL: SentenceTransformer | None = None


def get_embedder() -> SentenceTransformer:
    global _MODEL
    if _MODEL is None:
        # RTX 5080 VRAM은 vLLM 전용이므로 임베딩은 CPU(60GB RAM)에서 구동
        _MODEL = SentenceTransformer("BAAI/bge-m3", device="cpu")
    return _MODEL


def embed_texts(texts: list[str]) -> list[list[float]]:
    if not texts:
        return []
    vectors = get_embedder().encode(texts, normalize_embeddings=True)
    return vectors.tolist()


def embed_query(query: str) -> list[float]:
    return embed_texts([query])[0]
