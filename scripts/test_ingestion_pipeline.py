import asyncio
import json
import sys
import uuid
from pathlib import Path
from aiokafka import AIOKafkaProducer
from temporalio.client import Client

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "services" / "ingestion-worker"))
from app.models import ApprovalDecision
from app.workflows import DocumentIngestionWorkflow


async def main():
    wf_id = f"ingest-budget-audit-{uuid.uuid4().hex[:6]}"
    event = {
        "workflow_id": wf_id,
        "doc_id": "admin/public_budget_audit_guide.md",
        "file_path": "docs/public_budget_audit_guide.md",
        "department": "admin",
        "security_level": "confidential",
        "uploaded_by": "test_admin",
    }

    # 1) Kafka로 문서 수집 이벤트 발행
    producer = AIOKafkaProducer(bootstrap_servers="localhost:9092")
    await producer.start()
    try:
        await producer.send_and_wait("doc.ingestion.events", json.dumps(event).encode("utf-8"))
        print(f"[1] Kafka 이벤트 발행 완료 -> workflow_id={wf_id}")
    finally:
        await producer.stop()

    # 2) Temporal에서 실시간 진행률 Query 확인 (대외비이므로 WAITING_APPROVAL에서 멈춰 있어야 함)
    client = await Client.connect("localhost:7233")
    handle = client.get_workflow_handle(wf_id)
    await asyncio.sleep(3)
    progress = await handle.query(DocumentIngestionWorkflow.get_progress)
    print(f"[2] 현재 워크플로우 상태(Query): {progress}")

    # 3) 정보보안 관리자 승인 Signal 전송
    print("[3] 정보보안 관리자 승인 Signal 전송 중...")
    await handle.signal(
        DocumentIngestionWorkflow.approve_document,
        ApprovalDecision(approved=True, reviewer="sec_admin", reason="자체감사 기준 문서 대외비 승인"),
    )

    # 4) 최종 완료 결과 대기
    final_result = await handle.result()
    print(f"[4] 워크플로우 최종 완료: {final_result}")


if __name__ == "__main__":
    asyncio.run(main())
