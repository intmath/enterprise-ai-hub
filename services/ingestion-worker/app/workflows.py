from datetime import timedelta
from temporalio import workflow
from temporalio.common import RetryPolicy

with workflow.unsafe.imports_passed_through():
    from .activities import (
        embed_and_index_document,
        parse_and_validate_file,
        rollback_document_index,
        update_doc_status,
    )
    from .models import ApprovalDecision, IngestionRequest


@workflow.defn
class DocumentIngestionWorkflow:
    def __init__(self) -> None:
        self._status = "RECEIVED"
        self._progress_pct = 0
        self._message = "문서 접수됨"
        self._chunk_count = 0
        self._decision: ApprovalDecision | None = None

    # [Query API] UI/API가 언제든 실시간 진행률을 조회할 수 있는 엔드포인트
    @workflow.query
    def get_progress(self) -> dict:
        return {
            "status": self._status,
            "progress_pct": self._progress_pct,
            "message": self._message,
            "chunk_count": self._chunk_count,
        }

    # [Signal API] 보안 담당자가 대외비 문서를 승인/반려할 때 외부에서 신호 주입
    @workflow.signal
    async def approve_document(self, decision: ApprovalDecision) -> None:
        # TODO 1: 전달받은 decision을 self._decision에 저장하세요!
        self._decision = decision

    @workflow.run
    async def run(self, req: IngestionRequest) -> dict:
        wf_id = workflow.info().workflow_id
        retry_policy = RetryPolicy(
            initial_interval=timedelta(seconds=2),
            maximum_attempts=3,
        )

        # 1) 파싱 & 청킹 사전 검증
        self._status = "PARSING"
        self._progress_pct = 20
        self._message = "문서 파싱 및 구조적 청킹 중..."
        await workflow.execute_activity(
            update_doc_status,
            args=[req.doc_id, wf_id, req.file_path, req.department, req.security_level, "PARSING", "", 0, req.uploaded_by],
            start_to_close_timeout=timedelta(seconds=30),
        )

        parsed = await workflow.execute_activity(
            parse_and_validate_file,
            req,
            start_to_close_timeout=timedelta(minutes=2),
            retry_policy=retry_policy,
        )
        file_hash = parsed["file_hash"]
        self._chunk_count = parsed["chunk_count"]

        # 2) 대외비(confidential) 보안 승인 게이트 (Human-in-the-Loop!)
        if req.security_level == "confidential":
            self._status = "WAITING_APPROVAL"
            self._progress_pct = 40
            self._message = "대외비 문서: 보안 담당자 승인 대기 중..."
            await workflow.execute_activity(
                update_doc_status,
                args=[req.doc_id, wf_id, req.file_path, req.department, req.security_level, "WAITING_APPROVAL", file_hash, self._chunk_count, req.uploaded_by],
                start_to_close_timeout=timedelta(seconds=30),
            )

            # TODO 2: self._decision이 None이 아닐 때까지 워크플로우를 일시 정지(대기)하세요!
            # 힌트: await workflow.wait_condition(lambda: self._decision is not None)
            await workflow.wait_condition(lambda: self._decision is not None)

            if not self._decision.approved:
                self._status = "REJECTED"
                self._progress_pct = 100
                self._message = f"보안 승인 반려 ({self._decision.reviewer}: {self._decision.reason})"
                await workflow.execute_activity(
                    update_doc_status,
                    args=[
                        req.doc_id, wf_id, req.file_path, req.department, req.security_level,
                        "REJECTED", file_hash, 0, req.uploaded_by,
                        self._decision.reviewer, self._decision.reason,
                    ],
                    start_to_close_timeout=timedelta(seconds=30),
                )
                return self.get_progress()

        # 3) BGE-M3 임베딩 & OpenSearch 색인 (장애 시 Saga 보상 롤백)
        self._status = "INDEXING"
        self._progress_pct = 75
        self._message = "BGE-M3 임베딩 및 OpenSearch 색인 중..."
        reviewer = self._decision.reviewer if self._decision else "auto"
        reason = self._decision.reason if self._decision else "일반/사내 자동 승인"
        if workflow.patched("persist-indexing-status-v1"):
            await workflow.execute_activity(
                update_doc_status,
                args=[
                    req.doc_id, wf_id, req.file_path, req.department, req.security_level,
                    "INDEXING", file_hash, self._chunk_count, req.uploaded_by, reviewer, reason,
                ],
                start_to_close_timeout=timedelta(seconds=30),
            )
        try:
            indexed_count = await workflow.execute_activity(
                embed_and_index_document,
                req,
                start_to_close_timeout=timedelta(minutes=5),
                retry_policy=retry_policy,
            )
        except Exception as e:
            # Saga 보상: 실패 시 반만 색인된 데이터 정리
            await workflow.execute_activity(
                rollback_document_index,
                req.doc_id,
                start_to_close_timeout=timedelta(seconds=30),
            )
            self._status = "FAILED"
            self._message = f"색인 실패 (롤백 완료): {e}"
            await workflow.execute_activity(
                update_doc_status,
                args=[req.doc_id, wf_id, req.file_path, req.department, req.security_level, "FAILED", file_hash, 0, req.uploaded_by],
                start_to_close_timeout=timedelta(seconds=30),
            )
            raise

        # 4) 완료 상태 저장
        self._status = "INDEXED"
        self._progress_pct = 100
        self._chunk_count = indexed_count
        self._message = f"색인 완료 ({indexed_count}개 청크)"
        await workflow.execute_activity(
            update_doc_status,
            args=[
                req.doc_id, wf_id, req.file_path, req.department, req.security_level,
                "INDEXED", file_hash, indexed_count, req.uploaded_by, reviewer, reason,
            ],
            start_to_close_timeout=timedelta(seconds=30),
        )
        return self.get_progress()
