"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Search, ShieldCheck } from "lucide-react";
import { AuditLogItem, fetchAuditLogs } from "@/lib/api";

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function AuditTab() {
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [department, setDepartment] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setLogs(
        await fetchAuditLogs({
          limit: 50,
          department: department || undefined,
          search: search.trim() || undefined,
        })
      );
    } catch {
      // Keep previous view on transient failure
    } finally {
      setLoading(false);
    }
  }, [department, search]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="audit-dept-filter" className="block text-xs font-semibold text-slate-700 mb-1">
              부서 필터
            </label>
            <select
              id="audit-dept-filter"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="">전체 부서</option>
              <option value="admin">admin (행정/민원)</option>
              <option value="policy">policy (법령/보안규정)</option>
              <option value="hr">hr (인사/복무)</option>
            </select>
          </div>
          <div>
            <label htmlFor="audit-search-input" className="block text-xs font-semibold text-slate-700 mb-1">
              질의 또는 사용자 ID 검색
            </label>
            <div className="relative">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                id="audit-search-input"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="검색어 입력..."
                className="bg-white border border-slate-300 rounded-lg pl-9 pr-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 w-64"
              />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <p className="text-xs text-slate-600 hidden md:block">
            Kafka(<code className="text-blue-700 font-semibold">agent.audit.logs</code>) → Audit Consumer → PostgreSQL
          </p>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 disabled:opacity-50 text-sm font-medium text-slate-700"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            새로고침
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="audit-table-caption"
          className="table-wrapper"
        >
          <table className="w-full text-sm text-left border-collapse">
            <caption
              id="audit-table-caption"
              className="text-left px-5 py-3.5 text-base font-bold text-slate-900 border-b border-slate-200 bg-slate-50"
            >
              보안 감사 로그 내역 ({logs.length}건)
            </caption>
            <thead className="bg-slate-100 text-xs font-bold text-slate-700 border-b border-slate-200">
              <tr>
                <th scope="col" className="px-2.5 py-3">ID</th>
                <th scope="col" className="px-2.5 py-3">시각</th>
                <th scope="col" className="px-2.5 py-3">사용자 / 부서</th>
                <th scope="col" className="px-2.5 py-3">마스킹된 질의</th>
                <th scope="col" className="px-2.5 py-3">참조 문서</th>
                <th scope="col" className="px-2.5 py-3">Rerank</th>
                <th scope="col" className="px-2.5 py-3">검증</th>
                <th scope="col" className="px-2.5 py-3">지연</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-slate-800">
              {logs.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50">
                  <th scope="row" className="px-2.5 py-3 font-mono font-medium text-slate-500 whitespace-nowrap">
                    #{l.id}
                  </th>
                  <td
                    title={new Date(l.event_time).toLocaleString("ko-KR")}
                    className="px-2.5 py-3 whitespace-nowrap text-slate-600 font-mono text-xs"
                  >
                    {formatShortTime(l.event_time)}
                  </td>
                  <td className="px-2.5 py-3 whitespace-nowrap">
                    <span className="font-semibold text-slate-900">{l.user_id}</span>
                    <span className="ml-1 text-slate-500">({l.department})</span>
                  </td>
                  <td className="px-2.5 py-3 max-w-[230px] truncate">
                    {l.pii_masked && (
                      <span className="mr-1.5 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-300 text-xs font-semibold">
                        PII
                      </span>
                    )}
                    {l.masked_query}
                  </td>
                  <td className="px-2.5 py-3 font-mono text-blue-700 font-medium max-w-[210px] truncate">
                    {l.cited_doc_ids.length > 0 ? l.cited_doc_ids.join(", ") : "-"}
                  </td>
                  <td className="px-2.5 py-3 font-mono font-medium whitespace-nowrap">{l.top_rerank_score.toFixed(3)}</td>
                  <td className="px-2.5 py-3 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-semibold ${
                        l.hallucination_passed ? "text-emerald-700" : "text-rose-700"
                      }`}
                    >
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      {l.hallucination_passed ? "GROUNDED" : "CHECK"}
                    </span>
                  </td>
                  <td className="px-2.5 py-3 font-mono text-slate-600 whitespace-nowrap">{l.latency_ms}ms</td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                    조건에 해당하는 감사 로그가 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
