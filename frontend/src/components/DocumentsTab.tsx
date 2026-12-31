"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Clock,
  FileUp,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
  X,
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

const ALLOWED_EXTS = [".pdf", ".docx", ".hwpx", ".md", ".txt"];

interface QueuedFile {
  id: string;
  file: File;
  status: "pending" | "uploading" | "done" | "error";
  detail?: string;
}

async function readAllEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = [];
  while (true) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return all;
}

async function traverseEntry(entry: FileSystemEntry, out: File[]): Promise<void> {
  if (entry.isFile) {
    const f = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject)
    );
    out.push(f);
  } else if (entry.isDirectory) {
    const entries = await readAllEntries((entry as FileSystemDirectoryEntry).createReader());
    for (const child of entries) {
      await traverseEntry(child, out);
    }
  }
}

async function collectDroppedFiles(dt: DataTransfer): Promise<File[]> {
  const items = Array.from(dt.items || []);
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length === 0) {
    return Array.from(dt.files || []);
  }

  const out: File[] = [];
  for (const entry of entries) {
    try {
      await traverseEntry(entry, out);
    } catch {
      // 개별 항목 읽기 실패는 건너뜀
    }
  }
  return out;
}

export default function DocumentsTab({ user }: { user: AuthUser }) {
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [queuedFiles, setQueuedFiles] = useState<QueuedFile[]>([]);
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

  // 업로드·승인 직후 또는 파싱/색인 진행 중일 때 2초 간격 자동 갱신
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

  const addFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    let skipped = 0;
    const valid: File[] = [];

    for (const f of incoming) {
      if (f.name.startsWith(".")) {
        skipped += 1;
        continue;
      }
      const lower = f.name.toLowerCase();
      if (ALLOWED_EXTS.some((ext) => lower.endsWith(ext))) {
        valid.push(f);
      } else {
        skipped += 1;
      }
    }

    const existingKeys = new Set(queuedFiles.map((q) => `${q.file.name}::${q.file.size}`));
    const added: QueuedFile[] = [];
    for (const f of valid) {
      const key = `${f.name}::${f.size}`;
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        added.push({
          id: `${key}::${Math.random().toString(36).slice(2, 8)}`,
          file: f,
          status: "pending",
        });
      }
    }

    if (added.length > 0) {
      setQueuedFiles((prev) => [...prev, ...added]);
      setStatusTone("info");
      const skipNote = skipped > 0 ? ` (미지원 형식 ${skipped}개 제외)` : "";
      setStatusMsg(`${added.length}개 문서가 업로드 대기 목록에 추가되었습니다.${skipNote}`);
    } else if (skipped > 0) {
      setStatusTone("error");
      setStatusMsg(
        `지원되지 않는 파일만 선택되었습니다. (${skipped}개 제외 · 지원: ${ALLOWED_EXTS.join(", ")})`
      );
    }
  };

  const removeQueuedFile = (id: string) => {
    setQueuedFiles((prev) => prev.filter((q) => q.id !== id));
  };

  const clearQueuedFiles = () => {
    setQueuedFiles([]);
    setStatusMsg("");
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    const targets = queuedFiles.filter((q) => q.status !== "done");
    if (targets.length === 0 || uploading) return;

    setUploading(true);
    setStatusTone("info");
    setStatusMsg(`문서 ${targets.length}건 업로드 및 등록 접수 중...`);

    let successCount = 0;
    let failCount = 0;
    const succeededIds = new Set<string>();

    for (const item of targets) {
      setQueuedFiles((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, status: "uploading", detail: undefined } : q))
      );
      try {
        const fd = new FormData();
        fd.append("file", item.file);
        fd.append("department", department);
        fd.append("security_level", securityLevel);
        await uploadDocument(fd);
        successCount += 1;
        succeededIds.add(item.id);
        setQueuedFiles((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, status: "done", detail: "접수 완료" } : q))
        );
      } catch (err) {
        failCount += 1;
        const msg = err instanceof Error ? err.message : String(err);
        setQueuedFiles((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, status: "error", detail: msg } : q))
        );
      }
    }

    // 성공한 항목은 대기열에서 제거하고 오류 항목만 남겨 재확인/재시도 가능하게 유지
    setQueuedFiles((prev) => prev.filter((q) => !succeededIds.has(q.id)));

    if (failCount === 0) {
      setStatusTone("success");
      setStatusMsg(`총 ${successCount}건 업로드 접수 완료. 잠시 후 목록이 자동 갱신됩니다.`);
    } else if (successCount > 0) {
      setStatusTone("error");
      setStatusMsg(
        `업로드 접수 ${successCount}건 완료, 실패 ${failCount}건 (실패 항목은 대기 목록에서 확인하세요).`
      );
    } else {
      setStatusTone("error");
      setStatusMsg(`업로드 실패: ${failCount}건 모두 등록되지 않았습니다.`);
    }

    setUploading(false);
    if (successCount > 0) {
      setPollingUntil(Date.now() + 25000);
      setTimeout(loadDocs, 1000);
    }
  };

  const handleQueryProgress = async (wfId: string) => {
    try {
      const p = await fetchWorkflowProgress(wfId);
      setProgressMap((prev) => ({ ...prev, [wfId]: p }));
      setStatusTone("info");
      setStatusMsg(`[처리 상태] ${p.status} (${p.progress_pct}%): ${p.message}`);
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
        `검토 처리 완료: ${targetDoc.doc_id} (${approved ? "승인 → 색인 진행" : "반려"})`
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
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-300">
          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
          {approvedByAdmin ? "승인 · 색인 완료" : "색인 완료"}
        </span>
      );
    }
    if (status === "WAITING_APPROVAL") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-300">
          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
          승인 대기
        </span>
      );
    }
    if (status === "PARSING") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-800 border border-blue-300">
          파싱 중
        </span>
      );
    }
    if (status === "INDEXING") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-800 border border-blue-300">
          색인 중
        </span>
      );
    }
    if (status === "REJECTED") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-800 border border-rose-300">
          <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
          승인 반려
        </span>
      );
    }
    if (status === "FAILED") {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-800 border border-rose-300">
          <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
          처리 실패
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-800 border border-blue-300">
        {status}
      </span>
    );
  };

  const queueStatusBadge = (q: QueuedFile) => {
    if (q.status === "uploading") {
      return (
        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-800 border border-blue-300 shrink-0">
          업로드 중
        </span>
      );
    }
    if (q.status === "done") {
      return (
        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-300 shrink-0">
          접수 완료
        </span>
      );
    }
    if (q.status === "error") {
      return (
        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-800 border border-rose-300 shrink-0">
          오류
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-300 shrink-0">
        대기
      </span>
    );
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Multi-file & folder drag & drop upload card */}
      <form
        method="post"
        onSubmit={handleUpload}
        className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4"
      >
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={async (e) => {
            e.preventDefault();
            setDragging(false);
            const dropped = await collectDroppedFiles(e.dataTransfer);
            addFiles(dropped);
          }}
          className={`rounded-xl border-2 border-dashed p-6 text-center transition ${
            dragging
              ? "border-blue-500 bg-blue-50"
              : "border-slate-300 bg-slate-50 hover:border-blue-400"
          }`}
        >
          <FileUp
            className="w-8 h-8 text-blue-600 mx-auto mb-2"
            aria-hidden="true"
          />
          <p className="text-base font-semibold text-slate-900">
            문서 파일 또는 폴더를 이곳에 드래그하거나 선택하세요
          </p>
          <p className="text-sm text-slate-600 mt-1">
            지원 형식: <strong className="text-slate-900">.pdf · .docx · .hwpx(한글) · .md · .txt</strong> (파일당 최대 10MB, 보안 검증 자동 적용)
          </p>
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <label
              htmlFor="doc-file-input"
              className="inline-flex items-center gap-1.5 cursor-pointer px-4 py-2 rounded-lg bg-white hover:bg-slate-100 text-sm font-semibold text-blue-700 border border-slate-300 shadow-xs"
            >
              <FileUp className="w-4 h-4" aria-hidden="true" />
              파일 선택 (다중 가능)
            </label>
            <input
              id="doc-file-input"
              name="files"
              type="file"
              multiple
              accept=".pdf,.docx,.hwpx,.md,.txt"
              onChange={(e) => {
                addFiles(Array.from(e.target.files || []));
                e.target.value = "";
              }}
              className="sr-only"
            />

            <label
              htmlFor="doc-folder-input"
              className="inline-flex items-center gap-1.5 cursor-pointer px-4 py-2 rounded-lg bg-white hover:bg-slate-100 text-sm font-semibold text-slate-700 border border-slate-300 shadow-xs"
            >
              <FolderOpen className="w-4 h-4 text-blue-600" aria-hidden="true" />
              폴더 선택
            </label>
            <input
              id="doc-folder-input"
              name="folder"
              type="file"
              multiple
              {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
              onChange={(e) => {
                addFiles(Array.from(e.target.files || []));
                e.target.value = "";
              }}
              className="sr-only"
            />
          </div>

          {queuedFiles.length > 0 && (
            <div className="mt-4 text-left bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-3.5 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700">
                <span>선택된 문서 {queuedFiles.length}건</span>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={clearQueuedFiles}
                  className="text-slate-600 hover:text-rose-700 disabled:opacity-40"
                >
                  전체 비우기
                </button>
              </div>
              <ul className="max-h-48 overflow-y-auto divide-y divide-slate-100">
                {queuedFiles.map((q) => (
                  <li
                    key={q.id}
                    className="px-3.5 py-2 flex items-center justify-between gap-3 text-sm"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-xs font-medium text-slate-900 truncate">
                        {q.file.name}
                      </div>
                      <div className="text-xs text-slate-500 flex items-center gap-2">
                        <span>{(q.file.size / 1024).toFixed(1)} KB</span>
                        {q.detail && q.status === "error" && (
                          <span className="text-rose-700 truncate">{q.detail}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {queueStatusBadge(q)}
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => removeQueuedFile(q.id)}
                        aria-label={`${q.file.name} 대기 목록에서 제거`}
                        className="p-1 rounded text-slate-500 hover:text-rose-700 hover:bg-rose-50 disabled:opacity-40"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label htmlFor="doc-dept-select" className="block text-xs font-semibold text-slate-700 mb-1">
              소속 부서
            </label>
            <select
              id="doc-dept-select"
              name="department"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="admin">admin (행정/민원)</option>
              <option value="policy">policy (법령/보안규정)</option>
              <option value="hr">hr (인사/복무)</option>
            </select>
          </div>
          <div>
            <label htmlFor="doc-sec-select" className="block text-xs font-semibold text-slate-700 mb-1">
              보안 등급
            </label>
            <select
              id="doc-sec-select"
              name="security_level"
              value={securityLevel}
              onChange={(e) => setSecurityLevel(e.target.value)}
              className="bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="public">public (일반 — 즉시 자동 색인)</option>
              <option value="internal">internal (사내 — 즉시 자동 색인)</option>
              <option value="confidential">confidential (대외비 — 보안 승인 필수)</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={queuedFiles.length === 0 || uploading}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-sm font-semibold text-white transition"
          >
            {uploading
              ? "업로드 중..."
              : queuedFiles.length > 1
                ? `문서 ${queuedFiles.length}건 일괄 업로드`
                : "문서 업로드"}
          </button>

          <button
            type="button"
            onClick={loadDocs}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-sm font-medium text-slate-700 ml-auto"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            새로고침
          </button>
        </div>
      </form>

      {statusMsg && (
        <div
          aria-live="polite"
          className={`text-sm font-medium px-4 py-3 rounded-xl border ${
            statusTone === "success"
              ? "bg-emerald-50 border-emerald-300 text-emerald-800"
              : statusTone === "error"
                ? "bg-rose-50 border-rose-300 text-rose-800"
                : "bg-blue-50 border-blue-300 text-blue-800"
          }`}
        >
          {statusMsg}
        </div>
      )}

      {/* Accessible responsive documents table */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="docs-table-caption"
          className="table-wrapper"
        >
          <table className="w-full text-sm text-left border-collapse">
            <caption
              id="docs-table-caption"
              className="text-left px-5 py-3.5 text-base font-bold text-slate-900 border-b border-slate-200 bg-slate-50"
            >
              등록 문서 및 승인 현황 ({docs.length}건)
            </caption>
            <thead className="bg-slate-100 text-xs font-bold text-slate-700 border-b border-slate-200">
              <tr>
                <th scope="col" className="px-4 py-3">문서 ID</th>
                <th scope="col" className="px-4 py-3">부서 / 등급</th>
                <th scope="col" className="px-4 py-3">상태</th>
                <th scope="col" className="px-4 py-3">진행률</th>
                <th scope="col" className="px-4 py-3">청크</th>
                <th scope="col" className="px-4 py-3">업로더 / 검토자</th>
                <th scope="col" className="px-4 py-3">관리</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-slate-800">
              {docs.map((d) => {
                const pct = getProgressPercent(d);
                return (
                  <tr key={d.doc_id} className="hover:bg-slate-50">
                    <th scope="row" className="px-4 py-3.5 font-mono font-semibold text-blue-700">
                      {d.doc_id}
                    </th>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <span className="font-medium text-slate-800">{d.department}</span>
                      <span
                        className={`ml-2 px-2 py-0.5 rounded text-xs font-semibold ${
                          d.security_level === "confidential"
                            ? "bg-rose-50 text-rose-800 border border-rose-300"
                            : "bg-slate-100 text-slate-700 border border-slate-300"
                        }`}
                      >
                        {d.security_level}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">{statusBadge(d)}</td>
                    <td className="px-4 py-3.5 min-w-[140px]">
                      <div className="flex items-center gap-2">
                        <progress
                          aria-label={`${d.doc_id} 처리 진행률`}
                          max={100}
                          value={pct}
                          className="w-20 h-2.5 accent-blue-600 rounded overflow-hidden"
                        />
                        <span className="font-mono text-xs font-semibold text-slate-700">{pct}%</span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 font-mono font-medium">{d.chunk_count}</td>
                    <td className="px-4 py-3.5 text-slate-700">
                      <div className="font-medium">{d.uploaded_by}</div>
                      <div className="text-xs text-slate-500">
                        {d.reviewer ? `검토: ${d.reviewer}` : "-"}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => handleQueryProgress(d.workflow_id)}
                        className="px-2.5 py-1.5 rounded-md bg-white hover:bg-slate-100 text-xs font-semibold text-slate-800 border border-slate-300"
                      >
                        상태 조회
                      </button>
                      {d.status === "WAITING_APPROVAL" &&
                        (user.can_approve ? (
                          <button
                            type="button"
                            onClick={() => openApprovalModal(d)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-xs font-semibold text-white"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                            검토 / 승인
                          </button>
                        ) : (
                          <span className="text-xs font-medium text-amber-700">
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
        className="m-auto w-full max-w-md rounded-2xl bg-white border border-slate-300 text-slate-900 p-6 shadow-2xl"
      >
        <h1 id="approval-dialog-title" className="text-lg font-bold text-slate-900">
          대외비 문서 보안 승인 검토
        </h1>
        {targetDoc && (
          <div className="mt-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-sm space-y-1">
            <div className="font-mono font-semibold text-blue-700">{targetDoc.doc_id}</div>
            <div className="text-slate-700">
              부서: {targetDoc.department} · 등급: {targetDoc.security_level} · 청크: {targetDoc.chunk_count}개
            </div>
            <div className="text-slate-500 font-mono text-xs">
              처리 ID: {targetDoc.workflow_id}
            </div>
          </div>
        )}
        <div className="mt-4">
          <label
            htmlFor="approval-reason-input"
            className="block text-sm font-semibold text-slate-700 mb-1.5"
          >
            검토 의견 (감사 이력 기록)
          </label>
          <textarea
            id="approval-reason-input"
            rows={3}
            autoFocus
            value={reviewReason}
            onChange={(e) => setReviewReason(e.target.value)}
            className="w-full rounded-lg bg-white border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
          />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={closeApprovalModal}
            className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-sm font-semibold text-slate-800"
          >
            취소
          </button>
          <button
            type="button"
            disabled={submittingDecision}
            onClick={() => handleDecision(false)}
            className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-sm font-semibold text-white"
          >
            반려
          </button>
          <button
            type="button"
            disabled={submittingDecision}
            onClick={() => handleDecision(true)}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-sm font-semibold text-white"
          >
            승인
          </button>
        </div>
      </dialog>
    </div>
  );
}
