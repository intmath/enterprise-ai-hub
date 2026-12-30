"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Clock,
  FileUp,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import {
  approveDocument,
  AuthUser,
  DocumentItem,
  fetchDocuments,
  fetchWorkflowProgress,
  uploadDocument,
} from "@/lib/api";

interface ProgressState {
  status: string;
  progress_pct: number;
  message: string;
  chunk_count: number;
}

export default function DocumentsTab({ user }: { user: AuthUser }) {
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [department, setDepartment] = useState("admin");
  const [securityLevel, setSecurityLevel] = useState("confidential");
  const [uploading, setUploading] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [statusTone, setStatusTone] = useState<"info" | "success" | "error">("info");
  const [progressMap, setProgressMap] = useState<Record<string, ProgressState>>({});

  // Native <dialog> modal state for Human-in-the-Loop approval
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [targetDoc, setTargetDoc] = useState<DocumentItem | null>(null);
  const [reviewReason, setReviewReason] = useState("");
  const [submittingDecision, setSubmittingDecision] = useState(false);
  const [pollingUntil, setPollingUntil] = useState<number>(0);

  const loadDocs = async () => {
    try {
      setDocs(await fetchDocuments());
    } catch (e) {
      setStatusTone("error");
      setStatusMsg(`문서 목록 조회 오류: ${String(e)}`);
    }
  };

  useEffect(() => {
    loadDocs();
  }, []);

  const hasInFlightDocs = docs.some(
    (d) => d.status === "PARSING" || d.status === "INDEXING"
  );

  // 업로드·승인 직후 15초간 또는 파싱/색인 진행 중일 때 2초 간격 자동 갱신
  useEffect(() => {
    const remaining = pollingUntil - Date.now();
    if (!hasInFlightDocs && remaining <= 0) return;

    const timer = setInterval(() => {
      loadDocs();
      if (!hasInFlightDocs && Date.now() >= pollingUntil) {
        clearInterval(timer);
        setPollingUntil(0);
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [pollingUntil, hasInFlightDocs]);

  const handleSelectedFile = (f: File | null) => {
    if (!f) return;
    setFile(f);
    setStatusTone("info");
    setStatusMsg(`선택된 파일: ${f.name} (${(f.size / 1024).toFixed(1)} KB)`);
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || uploading) return;
    setUploading(true);
    setStatusTone("info");
    setStatusMsg("Kafka 이벤트 발행 및 Temporal 워크플로우 접수 중...");
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("department", department);
      fd.append("security_level", securityLevel);
      const res = await uploadDocument(fd);
      setStatusTone("success");
      setStatusMsg(
        `접수 완료: ${res.doc_id} (workflow_id=${res.workflow_id}). 잠시 후 자동 갱신됩니다.`
      );
      setFile(null);
      setPollingUntil(Date.now() + 15000);
      setTimeout(loadDocs, 1000);
    } catch (err) {
      setStatusTone("error");
      setStatusMsg(`업로드 오류: ${String(err)}`);
    } finally {
      setUploading(false);
    }
  };

  const handleQueryProgress = async (wfId: string) => {
    try {
      const p = await fetchWorkflowProgress(wfId);
      setProgressMap((prev) => ({ ...prev, [wfId]: p }));
      setStatusTone("info");
      setStatusMsg(`[Temporal Query] ${wfId} → ${p.status} (${p.progress_pct}%): ${p.message}`);
    } catch (err) {
      setStatusTone("error");
      setStatusMsg(`진행률 조회 오류: ${String(err)}`);
    }
  };

  const openApprovalModal = (doc: DocumentItem) => {
    setTargetDoc(doc);
    setReviewReason("정보보안 기준 및 마스킹 대상 검토 완료");
    dialogRef.current?.showModal();
  };

  const closeApprovalModal = () => {
    dialogRef.current?.close();
    setTargetDoc(null);
  };

  const handleDecision = async (approved: boolean) => {
    if (!targetDoc || submittingDecision) return;
    setSubmittingDecision(true);
    try {
      await approveDocument(
        targetDoc.workflow_id,
        approved,
        reviewReason.trim() || (approved ? "보안 검토 승인" : "보안 검토 반려")
      );
      setStatusTone(approved ? "success" : "info");
      setStatusMsg(
        `Temporal Signal 전송 완료: ${targetDoc.doc_id} (${approved ? "승인 → 색인 진행" : "반려"})`
      );
      closeApprovalModal();
      setPollingUntil(Date.now() + 15000);
      setTimeout(loadDocs, 1000);
    } catch (err) {
      setStatusTone("error");
      setStatusMsg(`승인 처리 오류: ${String(err)}`);
    } finally {
      setSubmittingDecision(false);
    }
  };

  const getProgressPercent = (doc: DocumentItem) => {
    if (doc.status === "INDEXED" || doc.status === "REJECTED") return 100;
    const queried = progressMap[doc.workflow_id];
    if (queried) return queried.progress_pct;
    if (doc.status === "INDEXING") return 75;
    if (doc.status === "WAITING_APPROVAL") return 40;
    if (doc.status === "PARSING") return 20;
    return 0;
  };

  const statusBadge = (doc: DocumentItem) => {
    const status = doc.status;
    if (status === "INDEXED") {
      const approvedByAdmin =
        doc.security_level === "confidential" ||
        (doc.reviewer && doc.reviewer !== "auto");
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-950/80 text-emerald-300 border border-emerald-800/70">
          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
          {approvedByAdmin ? "승인 · 색인 완료" : "색인 완료"}
        </span>
      );
    }
    if (status === "WAITING_APPROVAL") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-950/80 text-amber-300 border border-amber-800/70">
          <Clock className="w-3 h-3" aria-hidden="true" />
          승인 대기
        </span>
      );
    }
    if (status === "PARSING") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-950/80 text-sky-300 border border-sky-800/70">
          파싱 중
        </span>
      );
    }
    if (status === "INDEXING") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-950/80 text-sky-300 border border-sky-800/70">
          색인 중
        </span>
      );
    }
    if (status === "REJECTED") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-950/80 text-rose-300 border border-rose-800/70">
          <XCircle className="w-3 h-3" aria-hidden="true" />
          승인 반려
        </span>
      );
    }
    if (status === "FAILED") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-950/80 text-rose-300 border border-rose-800/70">
          <XCircle className="w-3 h-3" aria-hidden="true" />
          처리 실패
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-950/80 text-sky-300 border border-sky-800/70">
        {status}
      </span>
    );
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Drag & drop upload card */}
      <form
        onSubmit={handleUpload}
        className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4"
      >
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleSelectedFile(e.dataTransfer.files?.[0] || null);
          }}
          className={`rounded-xl border-2 border-dashed p-6 text-center transition ${
            dragging
              ? "border-sky-400 bg-sky-950/30"
              : "border-slate-700 bg-slate-950/50 hover:border-slate-600"
          }`}
        >
          <FileUp
            className="w-8 h-8 text-sky-400 mx-auto mb-2"
            aria-hidden="true"
          />
          <p className="text-sm font-medium text-slate-200">
            문서 파일을 이곳에 드래그하거나 선택하세요
          </p>
          <p className="text-xs text-slate-400 mt-1">
            지원 형식: <strong className="text-slate-200">.pdf · .docx · .hwpx(한글) · .md · .txt</strong> (최대 10MB, 시그니처·XXE 안전 검증)
          </p>
          <div className="mt-3">
            <label
              htmlFor="doc-file-input"
              className="inline-block cursor-pointer px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-sky-300 border border-slate-700"
            >
              파일 선택
            </label>
            <input
              id="doc-file-input"
              type="file"
              accept=".pdf,.docx,.hwpx,.md,.txt"
              onChange={(e) => handleSelectedFile(e.target.files?.[0] || null)}
              className="sr-only"
            />
          </div>
          {file && (
            <div className="mt-3 text-xs text-emerald-300 font-mono">
              선택됨: {file.name} ({(file.size / 1024).toFixed(1)} KB)
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label htmlFor="doc-dept-select" className="block text-xs text-slate-400 mb-1">
              소속 부서
            </label>
            <select
              id="doc-dept-select"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-sky-500"
            >
              <option value="admin">admin (행정/민원)</option>
              <option value="policy">policy (법령/보안규정)</option>
              <option value="hr">hr (인사/복무)</option>
            </select>
          </div>
          <div>
            <label htmlFor="doc-sec-select" className="block text-xs text-slate-400 mb-1">
              보안 등급
            </label>
            <select
              id="doc-sec-select"
              value={securityLevel}
              onChange={(e) => setSecurityLevel(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-sky-500"
            >
              <option value="public">public (일반 — 즉시 자동 색인)</option>
              <option value="internal">internal (사내 — 즉시 자동 색인)</option>
              <option value="confidential">confidential (대외비 — 보안 승인 필수)</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={!file || uploading}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-xs font-semibold text-white transition"
          >
            {uploading ? "접수 중..." : "업로드 (Kafka → Temporal)"}
          </button>

          <button
            type="button"
            onClick={loadDocs}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 ml-auto"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            새로고침
          </button>
        </div>
      </form>

      {statusMsg && (
        <div
          aria-live="polite"
          className={`text-xs px-4 py-2.5 rounded-xl border ${
            statusTone === "success"
              ? "bg-emerald-950/60 border-emerald-800 text-emerald-300"
              : statusTone === "error"
                ? "bg-rose-950/60 border-rose-800 text-rose-300"
                : "bg-sky-950/60 border-sky-800 text-sky-300"
          }`}
        >
          {statusMsg}
        </div>
      )}

      {/* Accessible responsive documents table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="docs-table-caption"
          className="table-wrapper"
        >
          <table className="w-full text-xs text-left border-collapse">
            <caption
              id="docs-table-caption"
              className="text-left px-5 py-3.5 text-sm font-semibold text-white border-b border-slate-800 bg-slate-950/60"
            >
              등록 문서 및 Temporal 승인 워크플로우 현황 ({docs.length}건)
            </caption>
            <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
              <tr>
                <th scope="col" className="px-4 py-3">문서 ID</th>
                <th scope="col" className="px-4 py-3">부서 / 등급</th>
                <th scope="col" className="px-4 py-3">상태</th>
                <th scope="col" className="px-4 py-3">진행률</th>
                <th scope="col" className="px-4 py-3">청크</th>
                <th scope="col" className="px-4 py-3">업로더 / 검토자</th>
                <th scope="col" className="px-4 py-3">Temporal 제어</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-slate-200">
              {docs.map((d) => {
                const pct = getProgressPercent(d);
                return (
                  <tr key={d.doc_id} className="hover:bg-slate-800/40">
                    <th scope="row" className="px-4 py-3 font-mono font-medium text-sky-300">
                      {d.doc_id}
                    </th>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="text-slate-200">{d.department}</span>
                      <span
                        className={`ml-2 px-1.5 py-0.5 rounded text-[10px] ${
                          d.security_level === "confidential"
                            ? "bg-rose-950 text-rose-300 border border-rose-800/60"
                            : "bg-slate-800 text-slate-300"
                        }`}
                      >
                        {d.security_level}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">{statusBadge(d)}</td>
                    <td className="px-4 py-3 min-w-[130px]">
                      <div className="flex items-center gap-2">
                        <progress
                          aria-label={`${d.doc_id} 처리 진행률`}
                          max={100}
                          value={pct}
                          className="w-20 h-2 accent-sky-500 rounded overflow-hidden"
                        />
                        <span className="font-mono text-[11px] text-slate-300">{pct}%</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono">{d.chunk_count}</td>
                    <td className="px-4 py-3 text-slate-400">
                      <div>{d.uploaded_by}</div>
                      <div className="text-[11px] text-slate-500">
                        {d.reviewer ? `검토: ${d.reviewer}` : "-"}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => handleQueryProgress(d.workflow_id)}
                        className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200"
                      >
                        진행률(Query)
                      </button>
                      {d.status === "WAITING_APPROVAL" &&
                        (user.can_approve ? (
                          <button
                            type="button"
                            onClick={() => openApprovalModal(d)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-700 hover:bg-emerald-600 text-white font-medium"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                            검토 / 승인
                          </button>
                        ) : (
                          <span className="text-[11px] text-amber-400/80">
                            (보안 관리자 권한 필요)
                          </span>
                        ))}
                    </td>
                  </tr>
                );
              })}
              {docs.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                    등록된 문서가 없습니다. 위 드롭존에서 파일을 업로드해 보세요.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Native <dialog> modal (no role="dialog" or aria-modal per Modern Web Guidance) */}
      <dialog
        ref={dialogRef}
        aria-labelledby="approval-dialog-title"
        onClose={() => setTargetDoc(null)}
        className="m-auto w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700 text-slate-100 p-6 shadow-2xl"
      >
        <h1 id="approval-dialog-title" className="text-base font-bold text-white">
          대외비 문서 보안 승인 검토
        </h1>
        {targetDoc && (
          <div className="mt-3 p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs space-y-1">
            <div className="font-mono text-sky-300">{targetDoc.doc_id}</div>
            <div className="text-slate-400">
              부서: {targetDoc.department} · 등급: {targetDoc.security_level} · 청크: {targetDoc.chunk_count}개
            </div>
            <div className="text-slate-500 font-mono text-[11px]">
              Workflow: {targetDoc.workflow_id}
            </div>
          </div>
        )}
        <div className="mt-4">
          <label
            htmlFor="approval-reason-input"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            검토 의견 (감사 이력 기록)
          </label>
          <textarea
            id="approval-reason-input"
            rows={3}
            autoFocus
            value={reviewReason}
            onChange={(e) => setReviewReason(e.target.value)}
            className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-sky-500"
          />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={closeApprovalModal}
            className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
          >
            취소
          </button>
          <button
            type="button"
            disabled={submittingDecision}
            onClick={() => handleDecision(false)}
            className="px-3.5 py-2 rounded-lg bg-rose-700 hover:bg-rose-600 disabled:opacity-50 text-xs font-medium text-white"
          >
            반려(Signal)
          </button>
          <button
            type="button"
            disabled={submittingDecision}
            onClick={() => handleDecision(true)}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-white"
          >
            승인(Signal)
          </button>
        </div>
      </dialog>
    </div>
  );
}
