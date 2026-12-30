"use client";

import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Check,
  ChevronRight,
  Copy,
  FileText,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  X,
} from "lucide-react";
import {
  AuthUser,
  Citation,
  StoredMessageItem,
  streamChat,
  submitFeedback,
} from "@/lib/api";

interface ChatMessage {
  id: number | null;
  role: "user" | "assistant";
  text: string;
  piiMasked?: boolean;
  citations?: Citation[];
  traceSteps?: string[];
  hallucinationPassed?: boolean;
  latencyMs?: number;
  rating?: -1 | 1 | null;
  isStreaming?: boolean;
}

const STARTER_CARDS = [
  {
    category: "행정/감사 (대외비)",
    title: "정보보안 침해사고 보고 및 대응 절차",
    query: "정보보안 침해사고 발생 시 보고 기한과 외부 통보 기준 알려줘",
  },
  {
    category: "공공 지침 (사내)",
    title: "공공기관 생성형 AI 민원 활용 지침",
    query: "민원 답변 초안을 AI로 작성했을 때 발송 전 필수 절차 알려줘",
  },
  {
    category: "보안 규정 · PII 테스트",
    title: "개인정보 마스킹 + 대외비 승인 규정",
    query: "내 번호 010-1234-5678인데 대외비 문서 색인 승인 규정 알려줘",
  },
  {
    category: "인사 복무 (일반)",
    title: "결혼 경조 지원금 및 연차·당직 기준",
    query: "본인 결혼 시 경조 지원금과 유급 휴가 일수는?",
  },
];

interface ChatTabProps {
  user: AuthUser;
  threadId: string;
  initialMessages: StoredMessageItem[];
  onTurnCompleted: () => void;
}

export default function ChatTab({
  user,
  threadId,
  initialMessages,
  onTurnCompleted,
}: ChatTabProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [liveSteps, setLiveSteps] = useState<string[]>([]);
  const [selectedCitation, setSelectedCitation] = useState<Citation | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mapped: ChatMessage[] = initialMessages.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.content,
      piiMasked: m.pii_masked,
      citations: m.citations,
      traceSteps: m.trace_steps,
      hallucinationPassed: m.hallucination_passed,
      latencyMs: m.latency_ms,
      rating: m.rating,
    }));
    setMessages(mapped);
    setLiveSteps([]);
    setSelectedCitation(null);
  }, [threadId, initialMessages]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, liveSteps]);

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setLiveSteps([]);
    setMessages((prev) =>
      prev.map((m, idx) =>
        idx === prev.length - 1 && m.isStreaming
          ? {
              ...m,
              isStreaming: false,
              text: m.text ? `${m.text}\n\n*(응답 생성이 중단되었습니다.)*` : "응답 생성이 중단되었습니다.",
            }
          : m
      )
    );
  };

  const handleSend = async (customQuery?: string) => {
    const query = (customQuery ?? input).trim();
    if (!query || loading) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setInput("");
    setLoading(true);
    setLiveSteps(["질의 접수 및 보안 가드레일 검사 중..."]);

    // 사용자 메시지 + 스트리밍용 빈 AI 말풍선 즉시 추가
    setMessages((prev) => [
      ...prev,
      { id: null, role: "user", text: query },
      { id: null, role: "assistant", text: "", isStreaming: true },
    ]);

    try {
      await streamChat(
        { query, threadId, signal: controller.signal },
        {
          onStep: (step) => {
            setLiveSteps((prev) => [...prev, `[${step.node}] ${step.message}`]);
          },
          onToken: (token) => {
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last && last.role === "assistant" && last.isStreaming) {
                next[next.length - 1] = { ...last, text: last.text + token };
              }
              return next;
            });
          },
          onReset: () => {
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last && last.role === "assistant" && last.isStreaming) {
                next[next.length - 1] = { ...last, text: "" };
              }
              return next;
            });
          },
          onDone: (done) => {
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              const updated: ChatMessage = {
                id: done.message_id,
                role: "assistant",
                text: done.answer,
                piiMasked: done.pii_masked,
                citations: done.citations,
                traceSteps: done.trace_steps,
                hallucinationPassed: done.hallucination_passed,
                latencyMs: done.latency_ms,
                rating: null,
                isStreaming: false,
              };
              if (last && last.role === "assistant" && last.isStreaming) {
                next[next.length - 1] = updated;
              } else {
                next.push(updated);
              }
              return next;
            });
            if (done.citations.length > 0) {
              setSelectedCitation(done.citations[0]);
            }
            onTurnCompleted();
          },
        }
      );
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          const errorMsg: ChatMessage = {
            id: null,
            role: "assistant",
            text: `오류가 발생했습니다: ${String(err)}`,
            isStreaming: false,
          };
          if (last && last.role === "assistant" && last.isStreaming) {
            next[next.length - 1] = errorMsg;
          } else {
            next.push(errorMsg);
          }
          return next;
        });
      }
    } finally {
      abortRef.current = null;
      setLoading(false);
      setLiveSteps([]);
    }
  };

  const handleCopy = async (idx: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx(null), 1600);
    } catch {
      // Clipboard blocked in non-HTTPS context — silently skip
    }
  };

  const handleFeedback = async (idx: number, rating: -1 | 1) => {
    const msg = messages[idx];
    if (!msg || msg.role !== "assistant") return;
    setMessages((prev) =>
      prev.map((m, i) => (i === idx ? { ...m, rating } : m))
    );
    try {
      await submitFeedback({
        message_id: msg.id,
        thread_id: threadId,
        rating,
      });
    } catch {
      // Revert if API fails
      setMessages((prev) =>
        prev.map((m, i) => (i === idx ? { ...m, rating: msg.rating ?? null } : m))
      );
    }
  };

  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      {/* Main chat column */}
      <div className="flex-1 min-w-0 flex flex-col h-full">
        <div ref={scrollRef} className="flex-1 overflow-y-auto px-6 py-6">
          <div className="max-w-3xl mx-auto space-y-6">
            {messages.length === 0 ? (
              <div className="pt-12 pb-6 space-y-8">
                <div className="text-center space-y-3">
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-sky-950/70 border border-sky-800/70 text-xs text-sky-300">
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    온프레미스 AI Agent
                  </div>
                  <h2 className="text-2xl font-bold text-white tracking-tight">
                    무엇을 도와드릴까요?
                  </h2>
                  <p className="text-sm text-slate-400 max-w-xl mx-auto">
                    부서 권한(<strong className="text-sky-300">{user.allowed_departments.join(", ")}</strong>)과
                    보안등급(<strong className="text-amber-300">{user.allowed_security_levels.join(", ")}</strong>)에
                    따라 인가된 사내 문서만 근거로 답변합니다.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {STARTER_CARDS.map((card) => (
                    <button
                      key={card.title}
                      type="button"
                      onClick={() => handleSend(card.query)}
                      className="text-left p-4 rounded-xl bg-slate-900/90 hover:bg-slate-800/90 border border-slate-800 hover:border-sky-700/80 transition group"
                    >
                      <div className="text-[11px] font-medium text-sky-400 mb-1">
                        {card.category}
                      </div>
                      <div className="text-sm font-semibold text-slate-100 flex items-center justify-between gap-2">
                        <span>{card.title}</span>
                        <ChevronRight
                          className="w-4 h-4 text-slate-500 group-hover:text-sky-400 transition shrink-0"
                          aria-hidden="true"
                        />
                      </div>
                      <p className="text-xs text-slate-400 mt-1 line-clamp-1">
                        {card.query}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m, idx) => (
                <div
                  key={idx}
                  className={`flex gap-3 ${m.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  {m.role === "assistant" && (
                    <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-sky-600 to-indigo-600 flex items-center justify-center shrink-0 mt-0.5">
                      <Sparkles className="w-4 h-4 text-white" aria-hidden="true" />
                    </div>
                  )}

                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 ${
                      m.role === "user"
                        ? "bg-sky-600 text-white text-sm leading-relaxed"
                        : "bg-slate-900 border border-slate-800 text-slate-100 flex-1 min-w-0"
                    }`}
                  >
                    {m.role === "user" ? (
                      <div className="whitespace-pre-wrap">{m.text}</div>
                    ) : (
                      <>
                        {/* Live agent reasoning steps while streaming */}
                        {m.isStreaming && liveSteps.length > 0 && (
                          <div className="mb-3 p-2.5 rounded-lg bg-slate-950/80 border border-sky-900/70 space-y-1 text-[11px]">
                            <div className="font-semibold text-sky-300 flex items-center gap-1.5">
                              <span className="inline-block w-1.5 h-1.5 rounded-full bg-sky-400 animate-ping" />
                              Agent 추론 파이프라인 실행 중
                            </div>
                            {liveSteps.map((s, si) => (
                              <div key={si} className="text-slate-400 pl-3">
                                → {s}
                              </div>
                            ))}
                          </div>
                        )}

                        {m.text ? (
                          <div
                            className={`markdown-body ${m.isStreaming ? "streaming-cursor" : ""}`}
                          >
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={{
                                a: ({ ...props }) => (
                                  <a {...props} target="_blank" rel="noopener noreferrer" />
                                ),
                              }}
                            >
                              {m.text}
                            </ReactMarkdown>
                          </div>
                        ) : m.isStreaming ? (
                          <div className="text-xs text-slate-400 py-1 animate-pulse">
                            근거 문서 검색 및 검증 중...
                          </div>
                        ) : null}

                        {/* Completed assistant footer */}
                        {!m.isStreaming && (
                          <div className="mt-3 pt-2.5 border-t border-slate-800 space-y-2.5">
                            {/* Badges + Feedback/Copy actions */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                {m.hallucinationPassed !== undefined && (
                                  <span
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium ${
                                      m.hallucinationPassed
                                        ? "bg-emerald-950/80 text-emerald-300 border border-emerald-800/70"
                                        : "bg-rose-950/80 text-rose-300 border border-rose-800/70"
                                    }`}
                                  >
                                    {m.hallucinationPassed ? (
                                      <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                                    ) : (
                                      <ShieldAlert className="w-3 h-3" aria-hidden="true" />
                                    )}
                                    {m.hallucinationPassed ? "GROUNDED" : "검증 주의"}
                                  </span>
                                )}
                                {m.piiMasked && (
                                  <span className="px-2 py-0.5 rounded-full bg-amber-950/80 text-amber-300 border border-amber-800/70">
                                    PII 마스킹 적용
                                  </span>
                                )}
                                {m.latencyMs !== undefined && m.latencyMs > 0 && (
                                  <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                                    {(m.latencyMs / 1000).toFixed(2)}s
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleCopy(idx, m.text)}
                                  aria-label="답변 복사"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-slate-400 hover:text-white hover:bg-slate-800 transition"
                                >
                                  {copiedIdx === idx ? (
                                    <>
                                      <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                                      복사됨
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                                      복사
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleFeedback(idx, 1)}
                                  aria-label="도움됨"
                                  aria-pressed={m.rating === 1}
                                  className={`p-1.5 rounded-md transition ${
                                    m.rating === 1
                                      ? "bg-emerald-900/70 text-emerald-300"
                                      : "text-slate-400 hover:text-emerald-300 hover:bg-slate-800"
                                  }`}
                                >
                                  <ThumbsUp className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleFeedback(idx, -1)}
                                  aria-label="개선 필요"
                                  aria-pressed={m.rating === -1}
                                  className={`p-1.5 rounded-md transition ${
                                    m.rating === -1
                                      ? "bg-rose-900/70 text-rose-300"
                                      : "text-slate-400 hover:text-rose-300 hover:bg-slate-800"
                                  }`}
                                >
                                  <ThumbsDown className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              </div>
                            </div>

                            {/* Citations chips */}
                            {m.citations && m.citations.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {m.citations.map((c, ci) => {
                                  const isSelected =
                                    selectedCitation?.doc_id === c.doc_id &&
                                    selectedCitation?.section === c.section;
                                  return (
                                    <button
                                      key={ci}
                                      type="button"
                                      onClick={() => setSelectedCitation(c)}
                                      className={`inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-lg border transition ${
                                        isSelected
                                          ? "bg-sky-900/60 border-sky-500 text-sky-200"
                                          : "bg-slate-950/80 border-slate-700 hover:border-sky-600 text-sky-300"
                                      }`}
                                    >
                                      <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />
                                      <span className="truncate max-w-[260px]">
                                        {c.doc_id} &gt; {c.section}
                                      </span>
                                      <span className="text-[10px] text-emerald-400 font-mono">
                                        {c.rerank_score.toFixed(3)}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            {/* Collapsible reasoning trace */}
                            {m.traceSteps && m.traceSteps.length > 0 && (
                              <details className="text-[11px] text-slate-400">
                                <summary className="cursor-pointer hover:text-slate-200 select-none">
                                  Agent 추론 파이프라인 상세 ({m.traceSteps.length}단계)
                                </summary>
                                <ol className="mt-1.5 space-y-1 pl-4 list-decimal text-slate-400">
                                  {m.traceSteps.map((s, si) => (
                                    <li key={si}>{s}</li>
                                  ))}
                                </ol>
                              </details>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Sticky prompt composer */}
        <div className="border-t border-slate-800 bg-slate-950/90 px-6 py-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="max-w-3xl mx-auto"
          >
            <div className="flex items-end gap-2 bg-slate-900 border border-slate-700 focus-within:border-sky-500 rounded-2xl p-2 shadow-lg">
              <label htmlFor="chat-prompt-input" className="sr-only">
                질문 입력
              </label>
              <textarea
                id="chat-prompt-input"
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder="행정 지침, 보안 규정, 인사 복무에 대해 질문하세요... (Shift+Enter 줄바꿈)"
                className="flex-1 bg-transparent px-3 py-2 text-sm text-white placeholder-slate-400 resize-none focus:outline-none max-h-36"
              />
              {loading ? (
                <button
                  type="button"
                  onClick={handleStop}
                  aria-label="응답 생성 중지"
                  className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-medium text-white transition"
                >
                  <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  중지
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim()}
                  aria-label="질문 전송"
                  className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-xs font-medium text-white transition"
                >
                  <Send className="w-3.5 h-3.5" aria-hidden="true" />
                  전송
                </button>
              )}
            </div>
            <p className="mt-2 text-center text-[11px] text-slate-500">
              입력한 개인정보는 자동 마스킹되며, 모든 질의·참조 문서는 Kafka 비동기 보안 감사 로그에 기록됩니다.
            </p>
          </form>
        </div>
      </div>

      {/* Right Citation Inspector Panel */}
      {selectedCitation && (
        <aside
          aria-label="근거 문서 원문 뷰어"
          className="w-96 shrink-0 border-l border-slate-800 bg-slate-900/95 flex flex-col h-full"
        >
          <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <FileText className="w-4 h-4 text-sky-400" aria-hidden="true" />
              근거 문서 원문
            </h2>
            <button
              type="button"
              onClick={() => setSelectedCitation(null)}
              aria-label="출처 패널 닫기"
              className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2 text-xs">
              <div className="font-mono font-semibold text-sky-300 break-all">
                {selectedCitation.doc_id}
              </div>
              <div className="text-slate-300">
                섹션: <span className="text-white font-medium">{selectedCitation.section}</span>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                  부서: {selectedCitation.department}
                </span>
                <span
                  className={`px-2 py-0.5 rounded ${
                    selectedCitation.security_level === "confidential"
                      ? "bg-rose-950 text-rose-300 border border-rose-800/60"
                      : "bg-slate-800 text-slate-300"
                  }`}
                >
                  등급: {selectedCitation.security_level}
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800/60 font-mono">
                  Rerank {selectedCitation.rerank_score.toFixed(4)}
                </span>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-950/90 border border-slate-800">
              <div className="markdown-body text-xs">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {selectedCitation.content}
                </ReactMarkdown>
              </div>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
