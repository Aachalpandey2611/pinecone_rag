import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Upload, File, CheckCircle, AlertCircle, Loader2, Database,
  Trash2, RefreshCw, Shield, Download, GitCompare, BarChart3,
  ChevronDown, ChevronUp
} from "lucide-react";
import { apiGet, apiPostForm, apiDelete, apiGetBlob } from "../lib/api";
import ReactMarkdown from "react-markdown";

interface IndexedDoc {
  docId: string;
  docName: string;
  chunksIndexed: number;
  timestamp: string;
}

interface AuditEntry {
  id: string;
  timestamp: string;
  userEmail: string;
  question: string;
  answer: string;
  sources: { docName: string; page: string; score: number }[];
  confidenceScore: number;
  feedback?: "like" | "dislike";
}

type AdminTab = "upload" | "compare" | "audit";

export const AdminPanel = () => {
  const [files, setFiles] = useState<FileList | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [indexedDocs, setIndexedDocs] = useState<IndexedDoc[]>([]);
  const [progress, setProgress] = useState(0);
  const [uploadStatus, setUploadStatus] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [activeTab, setActiveTab] = useState<AdminTab>("upload");

  // Compare state
  const [compareFiles, setCompareFiles] = useState<FileList | null>(null);
  const [comparing, setComparing] = useState(false);
  const [comparisonResult, setComparisonResult] = useState<string>("");

  // Audit state
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  // Stats
  const [stats, setStats] = useState<any>(null);

  // Load stored docs from localStorage
  useEffect(() => {
    try {
      const stored = window.sessionStorage?.getItem("nexusrag_docs");
      if (stored) setIndexedDocs(JSON.parse(stored));
    } catch {}
  }, []);

  const saveDocsToSession = (docs: IndexedDoc[]) => {
    setIndexedDocs(docs);
    try {
      window.sessionStorage?.setItem("nexusrag_docs", JSON.stringify(docs));
    } catch {}
  };

  const loadStats = async () => {
    try {
      const data = await apiGet("/api/stats");
      setStats(data.stats);
    } catch {}
  };

  useEffect(() => {
    loadStats();
  }, []);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!files || files.length === 0) return;

    setIsUploading(true);
    setProgress(0);
    setError("");
    setUploadStatus("");

    const newDocs: IndexedDoc[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setUploadStatus(`Indexing ${file.name}... (${i + 1}/${files.length})`);
      setProgress(Math.round(((i) / files.length) * 100));

      try {
        const formData = new FormData();
        formData.append("file", file);

        const result = await apiPostForm("/api/index", formData);

        newDocs.push({
          docId: result.docId,
          docName: result.docName,
          chunksIndexed: result.chunksIndexed,
          timestamp: new Date().toISOString(),
        });
      } catch (err: any) {
        setError(`Failed to index ${file.name}: ${err.message}`);
        console.error("Index error:", err);
      }
    }

    setProgress(100);
    setUploadStatus("Done!");
    saveDocsToSession([...indexedDocs, ...newDocs]);
    loadStats();

    setTimeout(() => {
      setIsUploading(false);
      setFiles(null);
      setUploadStatus("");
      setProgress(0);
    }, 1500);
  };

  const handleDelete = async (docId: string) => {
    try {
      await apiDelete(`/api/documents/${docId}`);
      saveDocsToSession(indexedDocs.filter((d) => d.docId !== docId));
      loadStats();
    } catch (err: any) {
      setError(`Failed to delete: ${err.message}`);
    }
  };

  const handleCompare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!compareFiles || compareFiles.length !== 2) {
      setError("Please select exactly 2 files to compare.");
      return;
    }

    setComparing(true);
    setComparisonResult("");
    setError("");

    try {
      const formData = new FormData();
      formData.append("files", compareFiles[0]);
      formData.append("files", compareFiles[1]);

      const result = await apiPostForm("/api/compare", formData);
      setComparisonResult(result.comparison);
    } catch (err: any) {
      setError(`Comparison failed: ${err.message}`);
    } finally {
      setComparing(false);
    }
  };

  const loadAudit = async () => {
    setAuditLoading(true);
    try {
      const data = await apiGet("/api/audit?limit=50");
      setAuditEntries(data.entries);
    } catch (err: any) {
      setError(`Failed to load audit: ${err.message}`);
    } finally {
      setAuditLoading(false);
    }
  };

  const exportAudit = async () => {
    try {
      const blob = await apiGetBlob("/api/audit/export");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `nexusrag-audit-${Date.now()}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(`Export failed: ${err.message}`);
    }
  };

  useEffect(() => {
    if (activeTab === "audit") loadAudit();
  }, [activeTab]);

  return (
    <div className="p-6 space-y-6 backdrop-blur-xl bg-white/5 border border-white/10 rounded-2xl shadow-2xl h-full overflow-y-auto scrollbar-thin">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-indigo-500/20 rounded-lg">
            <Database className="w-6 h-6 text-indigo-400" />
          </div>
          <div>
            <h2 className="font-semibold text-white">Admin Panel</h2>
            <p className="text-xs text-indigo-300/60">Manage knowledge base, compare docs, view audit trail</p>
          </div>
        </div>

        {stats && (
          <div className="flex items-center gap-2 px-3 py-1.5 bg-white/5 border border-white/10 rounded-lg">
            <BarChart3 className="w-4 h-4 text-indigo-400" />
            <span className="text-xs text-white/60">
              {stats.totalRecordCount ?? 0} vectors indexed
            </span>
          </div>
        )}
      </div>

      {/* Tab Navigation */}
      <div className="flex gap-1 bg-white/5 p-1 rounded-xl border border-white/10">
        {([
          { key: "upload" as AdminTab, label: "Upload & Index", icon: Upload },
          { key: "compare" as AdminTab, label: "Compare", icon: GitCompare },
          { key: "audit" as AdminTab, label: "Audit Log", icon: BarChart3 },
        ]).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => setActiveTab(key)}
            className={`flex-1 px-3 py-2 rounded-lg text-xs font-medium transition-all flex items-center justify-center gap-1.5 ${
              activeTab === key
                ? "bg-indigo-600 text-white shadow-lg"
                : "text-white/40 hover:text-white/80"
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* Error Display */}
      <AnimatePresence>
        {error && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            <p className="text-xs text-red-300 flex-1">{error}</p>
            <button onClick={() => setError("")} className="text-red-400 hover:text-red-300 text-xs">✕</button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ===== UPLOAD TAB ===== */}
      {activeTab === "upload" && (
        <div className="space-y-6">
          <form onSubmit={handleUpload} className="space-y-4">
            <div className="relative group">
              <input
                type="file"
                multiple
                {...({ webkitdirectory: "", directory: "" } as any)}
                onChange={(e) => setFiles(e.target.files)}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
              />
              <div className="border-2 border-dashed border-white/10 group-hover:border-indigo-500/50 rounded-xl p-8 flex flex-col items-center justify-center gap-4 transition-colors bg-white/5">
                <div className="p-4 bg-indigo-500/10 rounded-full">
                  <Upload className="w-8 h-8 text-indigo-400" />
                </div>
                <div className="text-center">
                  <p className="text-sm text-white/80 font-medium">
                    {files ? `${files.length} file(s) selected` : "Click or drag files to upload"}
                  </p>
                  <p className="text-xs text-white/40 mt-1">PDF, DOCX, XLSX, CSV, JSON, TXT supported (max {25}MB each)</p>
                </div>
              </div>
            </div>

            <div className="p-4 bg-indigo-500/10 border border-indigo-500/20 rounded-xl flex items-start gap-3">
              <Shield className="w-5 h-5 text-indigo-400 mt-0.5 shrink-0" />
              <div className="space-y-1">
                <h4 className="text-xs font-bold text-indigo-200">Enterprise Security</h4>
                <p className="text-[10px] text-indigo-200/60 leading-relaxed">
                  Documents are chunked and stored as vector embeddings in Pinecone. Raw text is not stored externally. All queries are verified server-side with Firebase Auth.
                </p>
              </div>
            </div>

            {isUploading && (
              <div className="space-y-2">
                <div className="flex justify-between text-xs text-white/60">
                  <span>{uploadStatus}</span>
                  <span>{progress}%</span>
                </div>
                <div className="h-1.5 w-full bg-white/5 rounded-full overflow-hidden">
                  <motion.div
                    className="h-full bg-indigo-500"
                    initial={{ width: 0 }}
                    animate={{ width: `${progress}%` }}
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={!files || isUploading}
              className="w-full py-3 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl text-sm font-semibold text-white transition-colors flex items-center justify-center gap-2"
            >
              {isUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4" />}
              {isUploading ? "Processing..." : "Index Documents"}
            </button>
          </form>

          {/* Indexed Documents List */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-white/40 uppercase tracking-wider">Indexed Documents</h3>
              <button onClick={loadStats} className="p-1.5 hover:bg-white/5 rounded-lg text-white/30 hover:text-white/60 transition-colors">
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 max-h-[300px] overflow-y-auto pr-2 scrollbar-thin scrollbar-thumb-white/10">
              <AnimatePresence>
                {indexedDocs.map((doc) => (
                  <motion.div
                    key={doc.docId}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 10 }}
                    className="flex items-center justify-between p-3 bg-white/5 border border-white/10 rounded-xl hover:border-white/20 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <File className="w-5 h-5 text-indigo-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-sm text-white/90 font-medium truncate">{doc.docName}</p>
                        <p className="text-[10px] text-white/40">
                          {doc.chunksIndexed} chunks • {new Date(doc.timestamp).toLocaleDateString()}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <CheckCircle className="w-4 h-4 text-emerald-400" />
                      <button
                        onClick={() => handleDelete(doc.docId)}
                        className="p-1.5 text-white/20 hover:text-red-400 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>

              {indexedDocs.length === 0 && (
                <div className="text-center py-8 text-white/20">
                  <Database className="w-12 h-12 mx-auto mb-2 opacity-10" />
                  <p className="text-sm italic">No documents indexed yet</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===== COMPARE TAB ===== */}
      {activeTab === "compare" && (
        <div className="space-y-6">
          <form onSubmit={handleCompare} className="space-y-4">
            <div className="relative group">
              <input
                type="file"
                multiple
                accept=".pdf,.docx,.txt,.md,.json,.csv"
                onChange={(e) => setCompareFiles(e.target.files)}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
              />
              <div className="border-2 border-dashed border-white/10 group-hover:border-indigo-500/50 rounded-xl p-6 flex flex-col items-center gap-3 transition-colors bg-white/5">
                <GitCompare className="w-8 h-8 text-indigo-400" />
                <p className="text-sm text-white/80 font-medium">
                  {compareFiles ? `${compareFiles.length} file(s) selected` : "Upload exactly 2 files to compare"}
                </p>
                <p className="text-xs text-white/40">Upload two versions of a document to see what changed</p>
              </div>
            </div>

            <button
              type="submit"
              disabled={!compareFiles || compareFiles.length !== 2 || comparing}
              className="w-full py-3 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl text-sm font-semibold text-white transition-colors flex items-center justify-center gap-2"
            >
              {comparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <GitCompare className="w-4 h-4" />}
              {comparing ? "Comparing..." : "Compare Documents"}
            </button>
          </form>

          {comparisonResult && (
            <div className="p-4 bg-white/5 border border-white/10 rounded-xl prose prose-invert prose-sm max-w-none overflow-y-auto max-h-[50vh]">
              <ReactMarkdown>{comparisonResult}</ReactMarkdown>
            </div>
          )}
        </div>
      )}

      {/* ===== AUDIT TAB ===== */}
      {activeTab === "audit" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-white/40 uppercase tracking-wider">
              Q&A Audit Trail ({auditEntries.length} entries)
            </h3>
            <div className="flex gap-2">
              <button onClick={loadAudit} className="p-1.5 hover:bg-white/5 rounded-lg text-white/30 hover:text-white/60 transition-colors">
                <RefreshCw className="w-4 h-4" />
              </button>
              <button
                onClick={exportAudit}
                className="flex items-center gap-1 px-2 py-1 bg-white/5 border border-white/10 rounded-lg text-xs text-white/50 hover:text-white/80 transition-colors"
              >
                <Download className="w-3 h-3" />
                Export CSV
              </button>
            </div>
          </div>

          {auditLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
            </div>
          ) : (
            <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-2 scrollbar-thin scrollbar-thumb-white/10">
              {auditEntries.map((entry) => (
                <AuditRow key={entry.id} entry={entry} />
              ))}

              {auditEntries.length === 0 && (
                <div className="text-center py-8 text-white/20">
                  <BarChart3 className="w-12 h-12 mx-auto mb-2 opacity-10" />
                  <p className="text-sm italic">No audit entries yet</p>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

function AuditRow({ entry }: { entry: AuditEntry }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="bg-white/5 border border-white/10 rounded-xl overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-white/5 transition-colors"
      >
        <div className="flex-1 min-w-0 mr-4">
          <p className="text-sm text-white/80 truncate">{entry.question}</p>
          <p className="text-[10px] text-white/30 mt-0.5">
            {entry.userEmail} • {new Date(entry.timestamp).toLocaleString()}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
            entry.confidenceScore >= 75 ? "bg-emerald-400/10 text-emerald-400" :
            entry.confidenceScore >= 50 ? "bg-amber-400/10 text-amber-400" :
            "bg-red-400/10 text-red-400"
          }`}>
            {entry.confidenceScore}%
          </span>
          {entry.feedback === "like" && <span className="text-emerald-400 text-xs">👍</span>}
          {entry.feedback === "dislike" && <span className="text-red-400 text-xs">👎</span>}
          {expanded ? <ChevronUp className="w-3 h-3 text-white/30" /> : <ChevronDown className="w-3 h-3 text-white/30" />}
        </div>
      </button>

      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-3 space-y-2 border-t border-white/5 pt-3">
              <div>
                <p className="text-[10px] text-white/30 uppercase font-bold mb-1">Answer</p>
                <p className="text-xs text-white/60 leading-relaxed">{entry.answer.slice(0, 500)}{entry.answer.length > 500 ? "..." : ""}</p>
              </div>
              {entry.sources.length > 0 && (
                <div>
                  <p className="text-[10px] text-white/30 uppercase font-bold mb-1">Sources</p>
                  <div className="flex flex-wrap gap-1">
                    {entry.sources.map((s, i) => (
                      <span key={i} className="text-[10px] px-1.5 py-0.5 bg-white/5 border border-white/10 rounded text-white/40">
                        {s.docName} p.{s.page} ({s.score}%)
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
