from typing import Annotated, TypedDict
from langchain_core.messages import AnyMessage
from langgraph.graph.message import add_messages


class AgentState(TypedDict):
    # 대화 이력 (add_messages 리듀서가 새 메시지를 기존 리스트에 자동 누적)
    messages: Annotated[list[AnyMessage], add_messages]

    # 현재 턴의 권한 컨텍스트 (RBAC) & 추론 모드
    allowed_departments: list[str]
    allowed_security_levels: list[str]
    enable_thinking: bool

    # 검색 & 추론 상태
    original_query: str
    rewritten_query: str
    retrieved_docs: list[dict]      # 1·2단계 검색 결과
    relevant_docs: list[dict]       # Grade 노드 통과한 검증 문서
    retry_count: int                # 재검색 루프 횟수
    gen_retry_count: int            # 환각 재생성 루프 횟수

    # 출력 & 추적용
    final_answer: str
    hallucination_passed: bool
    trace_steps: list[str]          # UI에 실시간 추론 단계를 보여줄 로그
