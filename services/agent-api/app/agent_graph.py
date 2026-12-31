import os
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from langgraph.graph import END, START, StateGraph

from packages.rag_core.embedder import embed_query
from packages.rag_core.opensearch_store import OpenSearchRetriever
from packages.rag_core.reranker import rerank_results
from packages.rag_core.schemas import AccessFilter
from .agent_state import AgentState

import re

VLLM_BASE_URL = os.getenv("VLLM_BASE_URL", "http://localhost:8001/v1")
LLM_MODEL = os.getenv("LLM_MODEL", "local-llm")
OPENSEARCH_HOST = os.getenv("OPENSEARCH_HOST", "http://localhost:9200")

fast_llm = ChatOpenAI(
    base_url=VLLM_BASE_URL,
    api_key="local-vllm-no-key",
    model=LLM_MODEL,
    temperature=0.1,
    streaming=True,
    extra_body={"chat_template_kwargs": {"enable_thinking": False}},
)

thinking_llm = ChatOpenAI(
    base_url=VLLM_BASE_URL,
    api_key="local-vllm-no-key",
    model=LLM_MODEL,
    temperature=0.6,
    streaming=True,
    extra_body={"chat_template_kwargs": {"enable_thinking": True}},
)

# 외부 스크립트 호환용 기본 별칭 (Non-Thinking)
llm = fast_llm

retriever = OpenSearchRetriever(host=OPENSEARCH_HOST)


def _strip_think_tags(text: str) -> str:
    """혹시 본문에 <think>...</think> 잔여 블록이 남아 있으면 방어적으로 제거합니다."""
    return re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()


def _get_latest_user_query(state: AgentState) -> str:
    for msg in reversed(state["messages"]):
        if isinstance(msg, HumanMessage):
            return str(msg.content)
    return state.get("original_query", "")


# [노드 1] 이전 대화가 있거나 재검색(retry >= 1)일 때만 LLM 질의 재작성
def rewrite_query(state: AgentState) -> dict:
    user_query = _get_latest_user_query(state)
    retry = state.get("retry_count", 0)
    history_msgs = state["messages"][-5:-1]

    # 1차 시도이고 이전 대화가 없으면 원본 질의 그대로 사용 (Query Drift 방지 + 속도 향상)
    if retry == 0 and not history_msgs:
        steps = list(state.get("trace_steps", []))
        steps.append(f"원본 질의 직접 검색(시도 1): {user_query}")
        return {
            "original_query": user_query,
            "rewritten_query": user_query,
            "trace_steps": steps,
        }

    history_lines = [
        f"{'사용자' if isinstance(m, HumanMessage) else 'AI'}: {str(m.content)[:200]}"
        for m in history_msgs
    ]
    history_text = "\n".join(history_lines) if history_lines else "(이전 대화 없음)"

    if retry == 0:
        sys_prompt = (
            "이전 대화 맥락을 반영해 사용자의 마지막 질문을 독립적인 한국어 검색어 1문장으로 만드세요. "
            "원래 질문에 없는 개념(예: 평균, 통계)을 임의로 추가하지 말고, 한글과 영문 용어만 출력하세요."
        )
    else:
        sys_prompt = (
            "이전 검색에서 관련 문서를 못 찾았습니다. 원래 질문의 핵심 단어에 공공기관 규정/지침 동의어만 덧붙여 "
            "짧은 한국어 검색 키워드 1줄을 출력하세요. 중국어(한자)는 절대 금지입니다."
        )

    resp = fast_llm.invoke([
        SystemMessage(content=sys_prompt),
        HumanMessage(content=f"[이전 대화]\n{history_text}\n\n[현재 질문]\n{user_query}"),
    ])
    rewritten = _strip_think_tags(resp.content)
    if re.search(r"[\u4e00-\u9fff？，。（）：]", rewritten):
        cleaned = re.sub(r"[\u4e00-\u9fff？，。（）：]+", "", rewritten).strip()
        rewritten = next((l.strip() for l in cleaned.splitlines() if l.strip()), "") or user_query

    steps = list(state.get("trace_steps", []))
    steps.append(f"질의 재작성(시도 {retry + 1}): {rewritten}")
    return {
        "original_query": user_query,
        "rewritten_query": rewritten,
        "trace_steps": steps,
    }


# [노드 2] OpenSearch Hybrid RRF + RBAC 필터 + Cross-Encoder Rerank
def retrieve_and_rerank(state: AgentState) -> dict:
    q = state["rewritten_query"]
    q_vec = embed_query(q)
    access_filter = AccessFilter(
        allowed_departments=state["allowed_departments"],
        allowed_security_levels=state["allowed_security_levels"],
    )
    candidates = retriever.hybrid_search(q, q_vec, access_filter, top_k=10)
    reranked = rerank_results(q, candidates, top_k=3)

    steps = list(state.get("trace_steps", []))
    steps.append(f"하이브리드 검색 & 리랭킹 완료: {len(reranked)}건 후보 확보")
    return {
        "retrieved_docs": [r.model_dump() for r in reranked],
        "trace_steps": steps,
    }


# [노드 3] CRAG 문서 적합성 채점 (고신뢰 Fast-Path + 경계선 LLM 검증)
def grade_documents(state: AgentState) -> dict:
    query = state["original_query"]
    docs = state.get("retrieved_docs", [])
    relevant = []

    for doc in docs:
        score = doc.get("rerank_score") or 0.0
        if score < 0.05:
            continue
        if score >= 0.40:
            # Cross-Encoder 고신뢰 구간은 즉시 통과 (속도 향상 + False Negative 방지)
            relevant.append(doc)
            continue

        grade_prompt = (
            "아래 [문서]가 [질문]에 답하는 데 도움이 되는 관련 규정·기준·표·절차를 포함하고 있나요?\n"
            "질문이 짧은 키워드라도 관련 규정이면 YES, 전혀 무관한 부서/주제면 NO 한 단어만 출력하세요.\n\n"
            f"[질문]: {query}\n\n[문서]:\n{doc['content']}"
        )
        verdict = _strip_think_tags(fast_llm.invoke([HumanMessage(content=grade_prompt)]).content).upper()
        if verdict.startswith("YES"):
            relevant.append(doc)

    retry = state.get("retry_count", 0)
    steps = list(state.get("trace_steps", []))
    steps.append(f"문서 적합성 검증(CRAG): {len(docs)}건 중 {len(relevant)}건 통과")

    return {
        "relevant_docs": relevant,
        "retry_count": retry + (0 if relevant else 1),
        "trace_steps": steps,
    }


# [분기 함수 1] CRAG 채점 결과에 따라 다음 노드 결정
def route_after_grade(state: AgentState) -> str:
    # TODO 1:
    # - state["relevant_docs"]가 1개 이상 있으면 -> "generate_answer"
    # - 관련 문서가 없고 state["retry_count"] <= 1 이면 -> "rewrite_query" (재검색 루프!)
    # - 그래도 없으면 -> "fallback_no_doc"
    if len(state["relevant_docs"]) >= 1:
        return "generate_answer"
    if state["retry_count"] <= 1:
        return "rewrite_query"
    return "fallback_no_doc"


# [노드 4] 관련 문서가 전혀 없을 때 안전 응답 (환각 원천 차단)
def fallback_no_doc(state: AgentState) -> dict:
    msg = (
        "현재 부여된 부서/보안등급 권한으로 접근 가능한 사내 문서에서 "
        "해당 질문에 대한 근거 내용을 찾을 수 없습니다. "
        "권한 확인이 필요하거나 문서가 아직 색인되지 않았을 수 있습니다."
    )
    steps = list(state.get("trace_steps", []))
    steps.append("관련 문서 미발견 -> 안전 거절 응답 반환")
    return {
        "final_answer": msg,
        "hallucination_passed": True,
        "messages": [AIMessage(content=msg)],
        "trace_steps": steps,
    }


# [노드 5] 근거 출처 포함 답변 생성
def generate_answer(state: AgentState) -> dict:
    docs = state["relevant_docs"]
    context = "\n\n".join(
        f"[출처: {d['doc_id']} > {d['section']}]\n{d['content']}" for d in docs
    )
    sys_prompt = (
        "당신은 공공기관 행정·규정 안내 AI 어시스턴트입니다.\n"
        "반드시 아래 [참고 문서]에 명시된 사실만 근거로 한국어로 정확하게 답변하세요.\n"
        "1. 문서에 없는 수치·절차·규정은 절대 추측하지 마세요.\n"
        "2. 핵심 답을 먼저 제시하고, 세부 절차나 기준 수치는 글머리 기호로 정리하세요.\n"
        "3. 답변 끝에 반드시 근거 출처를 [출처: 파일명 > 섹션] 형식으로 명시하세요."
    )
    use_thinking = bool(state.get("enable_thinking", False))
    active_llm = thinking_llm if use_thinking else fast_llm
    resp = active_llm.invoke([
        SystemMessage(content=sys_prompt),
        HumanMessage(content=f"[참고 문서]\n{context}\n\n[질문]\n{state['original_query']}"),
    ])
    answer = _strip_think_tags(resp.content)
    steps = list(state.get("trace_steps", []))
    steps.append("근거 기반 답변 생성 완료 (정밀 분석)" if use_thinking else "근거 기반 답변 생성 완료")
    return {"final_answer": answer, "trace_steps": steps}


# [노드 6] 환각 자가 검증 (Self-RAG)
def check_hallucination(state: AgentState) -> dict:
    context = "\n\n".join(d["content"] for d in state["relevant_docs"])
    answer = state["final_answer"]
    check_prompt = (
        "아래 [생성된 답변]의 모든 수치와 사실이 [참고 문서]에 근거하고 있나요?\n"
        "참고 문서에 없는 내용을 지어냈다면 HALLUCINATED, 모두 근거가 있다면 GROUNDED 한 단어만 출력하세요.\n\n"
        f"[참고 문서]\n{context}\n\n[생성된 답변]\n{answer}"
    )
    verdict = _strip_think_tags(fast_llm.invoke([HumanMessage(content=check_prompt)]).content).upper()
    passed = verdict.startswith("GROUNDED")
    gen_retry = state.get("gen_retry_count", 0)
    steps = list(state.get("trace_steps", []))
    steps.append(f"환각 자가 검증(Self-Check): {'통과(GROUNDED)' if passed else '재생성 필요'}")

    result = {
        "hallucination_passed": passed,
        "gen_retry_count": gen_retry + (0 if passed else 1),
        "trace_steps": steps,
    }
    # 통과했거나 최대 재생성(1회)에 도달하면 최종 AIMessage를 대화 이력에 기록
    if passed or gen_retry >= 1:
        result["messages"] = [AIMessage(content=answer)]
    return result


# [분기 함수 2] 환각 검증 결과에 따라 종료 또는 재생성
def route_after_hallucination(state: AgentState) -> str:
    # TODO 2:
    # - state["hallucination_passed"]가 True이거나 state["gen_retry_count"] > 1 이면 -> END
    # - 아니면 -> "generate_answer" (재생성 루프!)
    if state["hallucination_passed"] or state["gen_retry_count"] > 1:
        return END
    return "generate_answer"


def build_agent_graph(checkpointer=None):
    graph = StateGraph(AgentState)

    graph.add_node("rewrite_query", rewrite_query)
    graph.add_node("retrieve_and_rerank", retrieve_and_rerank)
    graph.add_node("grade_documents", grade_documents)
    graph.add_node("fallback_no_doc", fallback_no_doc)
    graph.add_node("generate_answer", generate_answer)
    graph.add_node("check_hallucination", check_hallucination)

    graph.add_edge(START, "rewrite_query")
    graph.add_edge("rewrite_query", "retrieve_and_rerank")
    graph.add_edge("retrieve_and_rerank", "grade_documents")

    graph.add_conditional_edges(
        "grade_documents",
        route_after_grade,
        {
            "generate_answer": "generate_answer",
            "rewrite_query": "rewrite_query",
            "fallback_no_doc": "fallback_no_doc",
        },
    )
    graph.add_edge("fallback_no_doc", END)
    graph.add_edge("generate_answer", "check_hallucination")

    graph.add_conditional_edges(
        "check_hallucination",
        route_after_hallucination,
        {
            END: END,
            "generate_answer": "generate_answer",
        },
    )

    return graph.compile(checkpointer=checkpointer)
