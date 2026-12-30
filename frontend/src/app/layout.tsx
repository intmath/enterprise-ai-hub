import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Enterprise AI Hub | 사내 AI Agent 포털",
  description:
    "vLLM · OpenSearch Nori+RRF · LangGraph CRAG · Kafka · Temporal · Airflow 기반 엔터프라이즈 AI Agent 플랫폼",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ko"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased dark`}
    >
      <body className="min-h-full h-full bg-slate-950 text-slate-100 overflow-hidden">
        {children}
      </body>
    </html>
  );
}
