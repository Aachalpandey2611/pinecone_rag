import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Send, User, Bot, ThumbsUp, ThumbsDown, FileText,
  Loader2, AlertTriangle, ChevronDown, ChevronUp, Gauge
} from "lucide-react";
import { apiPost } from "../lib/api";
import ReactMarkdown from "react-markdown";

interface Source {
  docName: string;
  page: string | number;
  score: number;
  chunkPreview: string;
}

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: Source[];
  confidenceScore?: number;
  auditId?: string;
  timestamp: Date;
}

type Mode = "auto" | "beginner" | "developer" | "interview";

const MODE_LABELS: Record<Mode, { label: string; desc: string }> = {
  auto: { label: "Balanced", desc: "Clear and professional" },
  beginner: { label: "Simple", desc: "Easy-to-understand language" },
  developer: { label: "Technical", desc: "Detailed with code & flows" },
  interview: { label: "Interview", desc: "Crisp and structured" },
};

function ConfidenceBadge({ score }: { score: number }) {
  const color =
    score >= 75 ? "text-emerald-400 bg-emerald-400/10 border-emerald-400/20" :
    score >= 50 ? "text-amber-400 bg-amber-400/10 border-amber-400/20" :
    "text-red-400 bg-red-400/10 border-red-400/20";

  const label = score >= 75 ? "High" : score >= 50 ? "Medium" : "Low";

  return (
    <div className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${color}`}>
      <Gauge className="w-3 h-3" />
      {label} ({score}%)
    </div>
  );
}

function SourceCard({ source, index }: { source: Source; index: number }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="bg-white/5 border border-white/10 rounded-lg overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between px-3 py-2 text-left hover:bg-white/5 transition-colors"
      >
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 bg-indigo-500/20 rounded flex items-center justify-center text-[10px] font-bold text-indigo-400">
            {index + 1}
          </div>
          <FileText className="w-3 h-3 text-white/30" />
          <span className="text-xs text-white/70 truncate max-w-[200px]">{source.docName}</span>
          {source.page !== "N/A" && (
            <span className="text-[10px] text-white/30">p.{source.page}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-white/30">{source.score}% match</span>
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
            <div className="px-3 pb-3 text-xs text-white/40 leading-relaxed border-t border-white/5 pt-2">
              {source.chunkPreview}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export const ChatInterface = () => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [mode, setMode] = useState<Mode>("auto");
  const [showModeSelector, setShowModeSelector] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;

    const userMsg = input.trim();
    setInput("");
    setIsLoading(true);

    const userMessage: Message = {
      id: crypto.randomUUID(),
      role: "user",
      content: userMsg,
      timestamp: new Date(),
    };

    setMessages((prev) => [...prev, userMessage]);

    try {
      const history = messages.slice(-10).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const data = await apiPost("/api/chat", {
        prompt: userMsg,
        history,
        mode,
      });

      const assistantMessage: Message = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: data.text,
        sources: data.sources,
        confidenceScore: data.confidenceScore,
        auditId: data.auditId,
        timestamp: new Date(),
      };

      setMessages((prev) => [...prev, assistantMessage]);
    } catch (error: any) {
      const errorMessage: Message = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: `Sorry, something went wrong: ${error.message}`,
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, errorMessage]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleFeedback = async (msg: Message, type: "like" | "dislike") => {
    if (!msg.auditId) return;
    try {
      await apiPost("/api/feedback", { auditId: msg.auditId, type });
    } catch (err) {
      console.error("Feedback error:", err);
    }
  };

  return (
    <div className="flex flex-col h-full w-full backdrop-blur-xl bg-white/5 border border-white/10 rounded-2xl overflow-hidden shadow-2xl">
      {/* Header */}
      <div className="p-4 border-b border-white/10 flex items-center justify-between bg-white/5">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-indigo-500/20 rounded-lg">
            <Bot className="w-6 h-6 text-indigo-400" />
          </div>
          <div>
            <h2 className="font-semibold text-white">Nexus AI</h2>
            <p className="text-xs text-indigo-300/60">Enterprise Knowledge Assistant</p>
          </div>
        </div>

        {/* Mode Selector */}
        <div className="relative">
          <button
            onClick={() => setShowModeSelector(!showModeSelector)}
            className="px-3 py-1.5 bg-white/5 border border-white/10 rounded-lg text-xs text-white/60 hover:text-white/80 transition-colors flex items-center gap-1.5"
          >
            {MODE_LABELS[mode].label}
            <ChevronDown className="w-3 h-3" />
          </button>

          <AnimatePresence>
            {showModeSelector && (
              <motion.div
                initial={{ opacity: 0, y: -5 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -5 }}
                className="absolute right-0 top-full mt-1 w-52 bg-[#1a1a1a] border border-white/10 rounded-xl shadow-2xl z-50 overflow-hidden"
              >
                {(Object.keys(MODE_LABELS) as Mode[]).map((m) => (
                  <button
                    key={m}
                    onClick={() => { setMode(m); setShowModeSelector(false); }}
                    className={`w-full px-3 py-2 text-left hover:bg-white/5 transition-colors ${mode === m ? "bg-indigo-500/10" : ""}`}
                  >
                    <p className={`text-xs font-medium ${mode === m ? "text-indigo-400" : "text-white/70"}`}>
                      {MODE_LABELS[m].label}
                    </p>
                    <p className="text-[10px] text-white/30">{MODE_LABELS[m].desc}</p>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-6 space-y-6 scrollbar-thin scrollbar-thumb-white/10">
        {messages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-center opacity-40">
            <Bot className="w-16 h-16 mb-4 text-indigo-400/30" />
            <p className="text-sm text-white/40">Ask a question about your indexed documents</p>
            <p className="text-xs text-white/20 mt-1">Responses are grounded in your enterprise knowledge base</p>
          </div>
        )}

        <AnimatePresence initial={false}>
          {messages.map((msg) => (
            <motion.div
              key={msg.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className={`flex gap-4 ${msg.role === "user" ? "flex-row-reverse" : ""}`}
            >
              <div className={`p-2 rounded-full h-fit shrink-0 ${msg.role === "user" ? "bg-indigo-600" : "bg-white/10"}`}>
                {msg.role === "user" ? <User className="w-5 h-5 text-white" /> : <Bot className="w-5 h-5 text-indigo-400" />}
              </div>

              <div className={`max-w-[80%] space-y-2 ${msg.role === "user" ? "items-end" : ""}`}>
                <div className={`p-4 rounded-2xl text-sm leading-relaxed ${
                  msg.role === "user"
                    ? "bg-indigo-600/20 text-indigo-50 border border-indigo-500/30 rounded-tr-none"
                    : "bg-white/5 text-white/90 border border-white/10 rounded-tl-none"
                }`}>
                  <div className="prose prose-invert prose-sm max-w-none">
                    <ReactMarkdown>{msg.content}</ReactMarkdown>
                  </div>
                </div>

                {/* Confidence Badge */}
                {msg.role === "assistant" && msg.confidenceScore !== undefined && (
                  <div className="flex items-center gap-2">
                    <ConfidenceBadge score={msg.confidenceScore} />
                    {msg.confidenceScore < 50 && (
                      <div className="flex items-center gap-1 text-[10px] text-amber-400/60">
                        <AlertTriangle className="w-3 h-3" />
                        <span>Low confidence — answer may be incomplete</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Sources */}
                {msg.sources && msg.sources.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[10px] text-white/30 uppercase tracking-wider font-bold">Sources</p>
                    {msg.sources.map((src, i) => (
                      <SourceCard key={i} source={src} index={i} />
                    ))}
                  </div>
                )}

                {/* Feedback */}
                {msg.role === "assistant" && (
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleFeedback(msg, "like")}
                      className="p-1 hover:text-indigo-400 text-white/20 transition-colors"
                      title="Helpful"
                    >
                      <ThumbsUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleFeedback(msg, "dislike")}
                      className="p-1 hover:text-red-400 text-white/20 transition-colors"
                      title="Not helpful"
                    >
                      <ThumbsDown className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </motion.div>
          ))}
        </AnimatePresence>

        {isLoading && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex gap-4">
            <div className="p-2 rounded-full bg-white/10 h-fit">
              <Bot className="w-5 h-5 text-indigo-400" />
            </div>
            <div className="p-4 bg-white/5 border border-white/10 rounded-2xl rounded-tl-none flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              <span className="text-xs text-white/40">Searching knowledge base...</span>
            </div>
          </motion.div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <form onSubmit={handleSend} className="p-4 bg-white/5 border-t border-white/10">
        <div className="relative flex items-center">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about your company documents..."
            className="w-full bg-white/5 border border-white/10 rounded-xl py-3 pl-4 pr-12 text-sm text-white placeholder:text-white/20 focus:outline-none focus:border-indigo-500/50 transition-colors"
          />
          <button
            type="submit"
            disabled={isLoading || !input.trim()}
            className="absolute right-2 p-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg text-white transition-colors"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
        <p className="mt-2 text-[10px] text-center text-white/20">
          Responses are grounded in your indexed documents via Retrieval-Augmented Generation.
        </p>
      </form>
    </div>
  );
};
