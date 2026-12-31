function getApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_BASE) return process.env.NEXT_PUBLIC_API_BASE;
  if (typeof window !== "undefined") {
    return `http://${window.location.hostname}:8100`;
  }
  return "http://localhost:8100";
}

// CSRF token kept in memory only (never localStorage) with cookie fallback
let inMemoryCsrfToken = "";

function setCsrfToken(token: string) {
  inMemoryCsrfToken = token || "";
}

function getCsrfToken(): string {
  if (inMemoryCsrfToken) return inMemoryCsrfToken;
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)agent_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

export interface AuthUser {
  id: number;
  username: string;
  display_name: string;
  department: "admin" | "policy" | "hr";
  role: "staff" | "engineer" | "security_admin";
  allowed_departments: string[];
  allowed_security_levels: string[];
  can_approve: boolean;
  csrf_token: string;
}

export interface Citation {
  doc_id: string;
  title: string;
  section: string;
  department: string;
  security_level: string;
  rerank_score: number;
  content: string;
}

export interface ChatDonePayload {
  thread_id: string;
  message_id: number | null;
  masked_query: string;
  pii_masked: boolean;
  answer: string;
  citations: Citation[];
  trace_steps: string[];
  hallucination_passed: boolean;
  latency_ms: number;
}

export interface ChatSessionItem {
  thread_id: string;
  user_id: string;
  department: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface StoredMessageItem {
  id: number;
  role: "user" | "assistant";
  content: string;
  pii_masked: boolean;
  citations: Citation[];
  trace_steps: string[];
  hallucination_passed: boolean;
  latency_ms: number;
  rating: -1 | 1 | null;
  created_at: string;
}

export interface DocumentItem {
  doc_id: string;
  workflow_id: string;
  department: string;
  security_level: string;
  status: string;
  chunk_count: number;
  uploaded_by: string;
  reviewer: string | null;
  review_reason: string | null;
  updated_at: string | null;
}

export interface AuditLogItem {
  id: number;
  event_time: string;
  user_id: string;
  department: string;
  security_clearance: string;
  masked_query: string;
  cited_doc_ids: string[];
  relevant_count: number;
  top_rerank_score: number;
  hallucination_passed: boolean;
  pii_masked: boolean;
  latency_ms: number;
}

export interface LlmopsDailyMetric {
  metric_date: string;
  total_queries: number;
  success_queries: number;
  no_doc_queries: number;
  grounded_rate: number;
  pii_masked_count: number;
  avg_rerank_score: number;
  p95_latency_ms: number;
}

export interface LlmopsEvalDetail {
  query: string;
  expect_blocked: boolean;
  expected_doc: string | null;
  cited_docs: string[];
  passed: boolean;
  latency_ms: number;
}

export interface LlmopsEvalRun {
  eval_date: string;
  total_cases: number;
  passed_cases: number;
  hit_rate: number;
  rbac_block_passed: boolean;
  avg_latency_ms: number;
  details: LlmopsEvalDetail[];
  evaluated_at: string | null;
}

export interface LlmopsFailedQuery {
  audit_log_id: number;
  metric_date: string;
  user_id: string;
  department: string;
  masked_query: string;
  rewritten_query: string;
  top_rerank_score: number;
  reason: string;
}

export interface LlmopsDashboardData {
  live_summary: {
    total_user_queries: number;
    grounded_rate: number;
    pii_masked_count: number;
    avg_latency_ms: number;
    feedback_total: number;
    feedback_positive: number;
    satisfaction_rate: number | null;
  };
  daily_metrics: LlmopsDailyMetric[];
  eval_runs: LlmopsEvalRun[];
  failed_queries: LlmopsFailedQuery[];
}

export async function checkHealth(): Promise<boolean> {
  try {
    const res = await fetch(`${getApiBase()}/health`, {
      cache: "no-store",
      credentials: "include",
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchMe(): Promise<AuthUser | null> {
  try {
    const res = await fetch(`${getApiBase()}/api/auth/me`, {
      cache: "no-store",
      credentials: "include",
    });
    if (!res.ok) return null;
    const user: AuthUser = await res.json();
    setCsrfToken(user.csrf_token);
    return user;
  } catch {
    return null;
  }
}

export async function signup(payload: {
  username: string;
  display_name: string;
  password: string;
  department: "admin" | "policy" | "hr";
  role: "staff" | "engineer" | "security_admin";
}): Promise<AuthUser> {
  const res = await fetch(`${getApiBase()}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "회원가입에 실패했습니다.");
  }
  const user: AuthUser = await res.json();
  setCsrfToken(user.csrf_token);
  return user;
}

export async function login(payload: {
  username: string;
  password: string;
}): Promise<AuthUser> {
  const res = await fetch(`${getApiBase()}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "아이디 또는 비밀번호가 올바르지 않습니다.");
  }
  const user: AuthUser = await res.json();
  setCsrfToken(user.csrf_token);
  return user;
}

export async function logout(): Promise<void> {
  await fetch(`${getApiBase()}/api/auth/logout`, {
    method: "POST",
    headers: { "X-CSRF-Token": getCsrfToken() },
    credentials: "include",
  });
  setCsrfToken("");
}

export async function streamChat(
  params: { query: string; threadId: string; enableThinking?: boolean; signal?: AbortSignal },
  handlers: {
    onStep: (step: { node: string; message: string }) => void;
    onToken: (token: string) => void;
    onReset: () => void;
    onDone: (payload: ChatDonePayload) => void;
  }
): Promise<void> {
  const res = await fetch(`${getApiBase()}/api/chat/stream`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": getCsrfToken(),
    },
    credentials: "include",
    signal: params.signal,
    body: JSON.stringify({
      query: params.query,
      thread_id: params.threadId,
      enable_thinking: Boolean(params.enableThinking),
    }),
  });

  if (res.status === 401) {
    throw new Error("세션이 만료되었습니다. 다시 로그인해 주세요.");
  }
  if (!res.ok || !res.body) {
    throw new Error(`채팅 API 오류 (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() || "";

    for (const block of blocks) {
      let eventType = "";
      let dataStr = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) eventType = line.slice(6).trim();
        if (line.startsWith("data:")) dataStr = line.slice(5).trim();
      }
      if (!dataStr) continue;
      const parsed = JSON.parse(dataStr);

      if (eventType === "step") {
        handlers.onStep(parsed);
      } else if (eventType === "token") {
        if (typeof parsed.content === "string") {
          handlers.onToken(parsed.content);
        }
      } else if (eventType === "reset") {
        handlers.onReset();
      } else if (eventType === "done") {
        handlers.onDone(parsed);
      }
    }
  }
}

export async function fetchSessions(): Promise<ChatSessionItem[]> {
  const res = await fetch(`${getApiBase()}/api/sessions`, {
    cache: "no-store",
    credentials: "include",
  });
  if (!res.ok) throw new Error("대화 세션 목록 조회 실패");
  return res.json();
}

export async function fetchSessionMessages(threadId: string): Promise<StoredMessageItem[]> {
  const res = await fetch(
    `${getApiBase()}/api/sessions/${encodeURIComponent(threadId)}/messages`,
    { cache: "no-store", credentials: "include" }
  );
  if (!res.ok) throw new Error("대화 이력 조회 실패");
  return res.json();
}

export async function deleteSession(threadId: string): Promise<void> {
  const res = await fetch(`${getApiBase()}/api/sessions/${encodeURIComponent(threadId)}`, {
    method: "DELETE",
    headers: { "X-CSRF-Token": getCsrfToken() },
    credentials: "include",
  });
  if (!res.ok) throw new Error("대화 삭제 실패");
}

export async function submitFeedback(payload: {
  message_id: number | null;
  thread_id: string;
  rating: -1 | 1;
  comment?: string;
}): Promise<void> {
  const res = await fetch(`${getApiBase()}/api/feedback`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": getCsrfToken(),
    },
    credentials: "include",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("피드백 저장 실패");
}

export async function fetchDocuments(): Promise<DocumentItem[]> {
  const res = await fetch(`${getApiBase()}/api/documents`, {
    cache: "no-store",
    credentials: "include",
  });
  if (!res.ok) throw new Error("문서 목록 조회 실패");
  return res.json();
}

export async function uploadDocument(
  formData: FormData
): Promise<{ workflow_id: string; doc_id: string; status: string }> {
  const res = await fetch(`${getApiBase()}/api/documents/upload`, {
    method: "POST",
    headers: { "X-CSRF-Token": getCsrfToken() },
    credentials: "include",
    body: formData,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "업로드 실패");
  }
  return res.json();
}

export async function fetchWorkflowProgress(workflowId: string): Promise<{
  status: string;
  progress_pct: number;
  message: string;
  chunk_count: number;
}> {
  const res = await fetch(
    `${getApiBase()}/api/documents/${encodeURIComponent(workflowId)}/progress`,
    { cache: "no-store", credentials: "include" }
  );
  if (!res.ok) throw new Error("진행률 조회 실패");
  return res.json();
}

export async function approveDocument(
  workflowId: string,
  approved: boolean,
  reason: string
): Promise<void> {
  const res = await fetch(
    `${getApiBase()}/api/documents/${encodeURIComponent(workflowId)}/approve`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": getCsrfToken(),
      },
      credentials: "include",
      body: JSON.stringify({ approved, reason }),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "승인 신호 전송 실패");
  }
}

export async function fetchLlmopsDashboard(): Promise<LlmopsDashboardData> {
  const res = await fetch(`${getApiBase()}/api/llmops/dashboard`, {
    cache: "no-store",
    credentials: "include",
  });
  if (!res.ok) throw new Error("LLMOps 대시보드 조회 실패");
  return res.json();
}

export async function fetchAuditLogs(params?: {
  limit?: number;
  department?: string;
  search?: string;
}): Promise<AuditLogItem[]> {
  const qs = new URLSearchParams();
  qs.set("limit", String(params?.limit ?? 50));
  if (params?.department) qs.set("department", params.department);
  if (params?.search) qs.set("search", params.search);
  const res = await fetch(`${getApiBase()}/api/audit-logs?${qs.toString()}`, {
    cache: "no-store",
    credentials: "include",
  });
  if (!res.ok) throw new Error("감사 로그 조회 실패");
  return res.json();
}
