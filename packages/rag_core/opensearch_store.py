from opensearchpy import OpenSearch, helpers
from .base import BaseRetriever
from .schemas import AccessFilter, DocumentChunk, SearchResult


class OpenSearchRetriever(BaseRetriever):
    def __init__(
        self,
        host: str = "http://localhost:9200",
        index_name: str = "enterprise_rag_docs",
        pipeline_name: str = "rrf-hybrid-pipeline",
    ):
        self.client = OpenSearch(hosts=[host], use_ssl=False, verify_certs=False)
        self.index_name = index_name
        self.pipeline_name = pipeline_name

    def ensure_initialized(self) -> None:
        # 1) 인덱스 생성 (한국어 Nori 복합어 분해 + 1024차원 Lucene HNSW kNN)
        if not self.client.indices.exists(index=self.index_name):
            index_body = {
                "settings": {
                    "index": {"knn": True},
                    "analysis": {
                        "tokenizer": {
                            "nori_mixed": {
                                "type": "nori_tokenizer",
                                "decompound_mode": "mixed",
                            }
                        },
                        "analyzer": {
                            "korean_nori": {
                                "type": "custom",
                                "tokenizer": "nori_mixed",
                                "filter": ["lowercase", "nori_part_of_speech"],
                            }
                        },
                    },
                },
                "mappings": {
                    "properties": {
                        "doc_id": {"type": "keyword"},
                        "chunk_id": {"type": "keyword"},
                        "chunk_index": {"type": "integer"},
                        "file_hash": {"type": "keyword"},
                        "department": {"type": "keyword"},
                        "security_level": {"type": "keyword"},
                        "title": {"type": "text", "analyzer": "korean_nori"},
                        "section": {"type": "keyword"},
                        "page": {"type": "integer"},
                        "content": {"type": "text", "analyzer": "korean_nori"},
                        "updated_at": {"type": "date"},
                        "embedding": {
                            "type": "knn_vector",
                            "dimension": 1024,
                            "method": {
                                "name": "hnsw",
                                "space_type": "cosinesimil",
                                "engine": "lucene",
                            },
                        },
                    }
                },
            }
            self.client.indices.create(index=self.index_name, body=index_body)
            print(f"[OpenSearch] 인덱스 '{self.index_name}' 생성 완료")

        # 2) 네이티브 RRF Search Pipeline 등록
        # TODO 1: OpenSearch 2.19의 score-ranker-processor (technique: "rrf", rank_constant: 60)
        # 힌트: "phase_results_processors" 안에 {"score-ranker-processor": {"combination": {...}}} 구조!
        pipeline_body = {
            "description": "Hybrid search pipeline using RRF",
            "phase_results_processors": [
                {
                    "score-ranker-processor": {
                        "combination": {
                            "technique": "rrf",     # <- 채워보세요!
                            "rank_constant": 60,   # <- 채워보세요! (기본 60)
                        }
                    }
                }
            ],
        }
        self.client.transport.perform_request(
            "PUT", f"/_search/pipeline/{self.pipeline_name}", body=pipeline_body
        )
        print(f"[OpenSearch] RRF 파이프라인 '{self.pipeline_name}' 등록 완료")

    def delete_by_doc_id(self, doc_id: str) -> int:
        resp = self.client.delete_by_query(
            index=self.index_name,
            body={"query": {"term": {"doc_id": doc_id}}},
            refresh=True,
        )
        return resp.get("deleted", 0)

    def upsert_chunks(self, chunks: list[DocumentChunk]) -> int:
        if not chunks:
            return 0
        actions = [
            {
                "_index": self.index_name,
                "_id": chunk.chunk_id,
                "_source": chunk.model_dump(),
            }
            for chunk in chunks
        ]
        success, _ = helpers.bulk(self.client, actions, refresh=True)
        return success

    def hybrid_search(
        self,
        query: str,
        query_vector: list[float],
        access_filter: AccessFilter,
        top_k: int = 20,
    ) -> list[SearchResult]:
        # TODO 2: 부서(department) AND 보안등급(security_level) 동시 Pre-filter 조건 작성
        # 힌트: {"bool": {"filter": [{"terms": {"department": ...}}, {"terms": {"security_level": ...}}]}}
        acl_filter = {
            "bool": {
                "filter": [
                    {"terms": {"department": access_filter.allowed_departments}},
                    {"terms": {"security_level": access_filter.allowed_security_levels}},
                ]
            }
        }

        body = {
            "size": top_k,
            "_source": {"excludes": ["embedding"]},
            "query": {
                "hybrid": {
                    "queries": [
                        {
                            "bool": {
                                "must": [
                                    {
                                        "multi_match": {
                                            "query": query,
                                            "fields": ["title^2.0", "content"],
                                        }
                                    }
                                ],
                                "filter": [acl_filter],
                            }
                        },
                        {
                            "knn": {
                                "embedding": {
                                    "vector": query_vector,
                                    "k": top_k,
                                    "filter": acl_filter,
                                }
                            }
                        },
                    ]
                }
            },
        }

        resp = self.client.search(
            index=self.index_name,
            body=body,
            params={"search_pipeline": self.pipeline_name},
        )

        results = []
        for hit in resp["hits"]["hits"]:
            src = hit["_source"]
            results.append(
                SearchResult(
                    chunk_id=src["chunk_id"],
                    doc_id=src["doc_id"],
                    title=src["title"],
                    section=src["section"],
                    page=src["page"],
                    department=src["department"],
                    security_level=src["security_level"],
                    content=src["content"],
                    score=hit["_score"],
                )
            )
        return results
