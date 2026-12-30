"use client";

import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldCheck,
  ThumbsUp,
} from "lucide-react";
import { fetchLlmopsDashboard, LlmopsDashboardData } from "@/lib/api";

export default function LlmopsDashboardTab() {
  const [data, setData] = useState<LlmopsDashboardData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      setData(await fetchLlmopsDashboard());
    } catch (e) {
      setError(`대시보드 조회 오류: ${String(e)}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (loading && !data) {
    return (
      <div className="p-6 max-w-6xl mx-auto text-sm text-slate-400">
        Airflow LLMOps 배치 마트 데이터를 불러오는 중...
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 max-w-6xl mx-auto">
        <div className="p-4 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs">
          {error}
        </div>
      </div>
    );
  }

  if (!data) return null;

  const latestEval = data.eval_runs[0];
  const latestMetric = data.daily_metrics[data.daily_metrics.length - 1];
  const maxQueries = Math.max(
    1,
    ...data.daily_metrics.map((m) => m.total_queries)
  );
  const maxP95 = Math.max(
    1,
    ...data.daily_metrics.map((m) => m.p95_latency_ms)
  );

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-400">
          Apache Airflow(<code className="text-sky-300">llmops_daily_mart</code>) 일간 집계 마트 ·
          골든 회귀 평가 · 사용자 피드백 통합 현황
        </p>
        <button
          type="button"
          onClick={load}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          새로고침
        </button>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>실사용자 누적 질의</span>
            <Activity className="w-4 h-4 text-sky-400" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold text-white font-mono">
            {data.live_summary.total_user_queries}
            <span className="text-xs font-normal text-slate-400 ml-1">건</span>
          </div>
          <div className="text-[11px] text-slate-400">
            PII 자동 마스킹 <strong className="text-amber-300">{data.live_summary.pii_masked_count}건</strong>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>환각 검증 통과율</span>
            <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold text-emerald-400 font-mono">
            {data.live_summary.grounded_rate.toFixed(1)}%
          </div>
          <div className="text-[11px] text-slate-400">
            Self-Check GROUNDED 기준
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>P95 응답 지연시간</span>
            <Clock className="w-4 h-4 text-indigo-400" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold text-white font-mono">
            {latestMetric ? `${(latestMetric.p95_latency_ms / 1000).toFixed(2)}s` : `${(data.live_summary.avg_latency_ms / 1000).toFixed(2)}s`}
          </div>
          <div className="text-[11px] text-slate-400">
            평균 {(data.live_summary.avg_latency_ms / 1000).toFixed(2)}s · 일간 배치 집계
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>골든 평가 · 만족도</span>
            <ThumbsUp className="w-4 h-4 text-sky-400" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold text-sky-300 font-mono">
            {latestEval ? `${latestEval.hit_rate.toFixed(0)}%` : "-"}
          </div>
          <div className="text-[11px] text-slate-400">
            {latestEval ? (
              <span className={latestEval.rbac_block_passed ? "text-emerald-400" : "text-rose-400"}>
                RBAC 차단 {latestEval.rbac_block_passed ? "통과" : "실패"}
              </span>
            ) : (
              "평가 대기"
            )}
            <span className="ml-2">
              · 👍{" "}
              {data.live_summary.satisfaction_rate !== null
                ? `${data.live_summary.satisfaction_rate}% (${data.live_summary.feedback_positive}/${data.live_summary.feedback_total})`
                : "집계 전"}
            </span>
          </div>
        </div>
      </div>

      {/* Daily Trend Bar Chart (Airflow llmops_daily_metrics) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
          <h2 className="text-sm font-semibold text-white mb-4">
            일자별 질의 처리량 (성공 vs 미발견)
          </h2>
          {data.daily_metrics.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              아직 집계된 Airflow 일간 마트가 없습니다.
            </p>
          ) : (
            <div className="space-y-3">
              {data.daily_metrics.map((m) => {
                const successPct = (m.success_queries / maxQueries) * 100;
                const noDocPct = (m.no_doc_queries / maxQueries) * 100;
                return (
                  <div key={m.metric_date} className="space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-300 font-mono">
                      <span>{m.metric_date}</span>
                      <span>
                        총 {m.total_queries}건 (성공 {m.success_queries} / 미발견 {m.no_doc_queries})
                      </span>
                    </div>
                    <div className="h-4 w-full bg-slate-950 rounded-md overflow-hidden flex border border-slate-800">
                      <div
                        style={{ width: `${successPct}%` }}
                        className="bg-emerald-500/80 h-full"
                        title={`성공 ${m.success_queries}건`}
                      />
                      <div
                        style={{ width: `${noDocPct}%` }}
                        className="bg-amber-500/80 h-full"
                        title={`미발견 ${m.no_doc_queries}건`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
          <h2 className="text-sm font-semibold text-white mb-4">
            일자별 P95 응답 지연시간 (ms)
          </h2>
          {data.daily_metrics.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              아직 집계된 Airflow 일간 마트가 없습니다.
            </p>
          ) : (
            <div className="space-y-3">
              {data.daily_metrics.map((m) => {
                const widthPct = (m.p95_latency_ms / maxP95) * 100;
                return (
                  <div key={m.metric_date} className="space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-300 font-mono">
                      <span>{m.metric_date}</span>
                      <span>
                        P95 {m.p95_latency_ms.toLocaleString()}ms · Avg Rerank {m.avg_rerank_score}
                      </span>
                    </div>
                    <div className="h-4 w-full bg-slate-950 rounded-md overflow-hidden border border-slate-800">
                      <div
                        style={{ width: `${widthPct}%` }}
                        className="bg-sky-500/85 h-full"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Golden Regression Evaluation Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="eval-runs-caption"
          className="table-wrapper"
        >
          <table className="w-full text-xs text-left border-collapse">
            <caption
              id="eval-runs-caption"
              className="text-left px-5 py-3.5 text-sm font-semibold text-white border-b border-slate-800 bg-slate-950/60"
            >
              골든 평가셋 자동 회귀 검증 이력 (llmops_eval_runs)
            </caption>
            <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
              <tr>
                <th scope="col" className="px-4 py-3">평가 날짜</th>
                <th scope="col" className="px-4 py-3">통과 건수</th>
                <th scope="col" className="px-4 py-3">정확도(Hit Rate)</th>
                <th scope="col" className="px-4 py-3">RBAC 대외비 차단</th>
                <th scope="col" className="px-4 py-3">평균 지연시간</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-slate-200">
              {data.eval_runs.map((run) => (
                <tr key={run.eval_date} className="hover:bg-slate-800/40">
                  <th scope="row" className="px-4 py-3 font-mono font-medium text-sky-300">
                    {run.eval_date}
                  </th>
                  <td className="px-4 py-3 font-mono">
                    {run.passed_cases} / {run.total_cases}
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-950/80 text-emerald-300 border border-emerald-800/60 font-mono">
                      <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                      {run.hit_rate}%
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={
                        run.rbac_block_passed ? "text-emerald-400 font-medium" : "text-rose-400 font-medium"
                      }
                    >
                      {run.rbac_block_passed ? "PASS (노출 0건)" : "FAIL"}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-300">
                    {run.avg_latency_ms}ms
                  </td>
                </tr>
              ))}
              {data.eval_runs.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    아직 실행된 회귀 평가 결과가 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Failed Queries Queue */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="failed-queries-caption"
          className="table-wrapper"
        >
          <table className="w-full text-xs text-left border-collapse">
            <caption
              id="failed-queries-caption"
              className="text-left px-5 py-3.5 text-sm font-semibold text-white border-b border-slate-800 bg-slate-950/60"
            >
              RAG 튜닝 대상 실패·저신뢰 질의 큐 (llmops_failed_queries)
            </caption>
            <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
              <tr>
                <th scope="col" className="px-4 py-3">날짜</th>
                <th scope="col" className="px-4 py-3">사용자/부서</th>
                <th scope="col" className="px-4 py-3">원본 질의</th>
                <th scope="col" className="px-4 py-3">재작성 질의</th>
                <th scope="col" className="px-4 py-3">Rerank</th>
                <th scope="col" className="px-4 py-3">사유</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-slate-200">
              {data.failed_queries.map((q) => (
                <tr key={q.audit_log_id} className="hover:bg-slate-800/40">
                  <td className="px-4 py-2.5 font-mono text-slate-400 whitespace-nowrap">
                    {q.metric_date}
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    {q.user_id} <span className="text-slate-500">({q.department})</span>
                  </td>
                  <td className="px-4 py-2.5 max-w-xs truncate">{q.masked_query}</td>
                  <td className="px-4 py-2.5 max-w-xs truncate text-slate-400">
                    {q.rewritten_query || "-"}
                  </td>
                  <td className="px-4 py-2.5 font-mono">{q.top_rerank_score.toFixed(3)}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-950/80 text-amber-300 border border-amber-800/60">
                      <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                      {q.reason}
                    </span>
                  </td>
                </tr>
              ))}
              {data.failed_queries.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    추출된 실패 질의가 없습니다.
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
