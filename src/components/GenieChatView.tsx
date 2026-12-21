import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Send, Volume2, VolumeX, Wrench } from 'lucide-react';
import { api, streamGenieChat } from '../api';
import type { Cart, ChatMessage, ToolTraceEntry, UserMemory, UserProfile } from '../types';

interface GenieChatViewProps {
  token: string | null;
  user: UserProfile | null;
  memory: UserMemory | null;
  cart: Cart | null;
  pendingPrompt: string | null;
  onConsumePendingPrompt: () => void;
  onCartUpdated: (cart: Cart) => void;
  onOpenCart: () => void;
  onOpenAuth: () => void;
}

const STARTER_PROMPTS = [
  "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts.",
  "Find Jain food near me.",
  "Mujhe 300 ke andar kuch spicy order karna hai, peanuts nahi chahiye.",
  "Show me my cart.",
];

export function GenieChatView({
  token,
  user,
  memory,
  cart,
  pendingPrompt,
  onConsumePendingPrompt,
  onCartUpdated,
  onOpenCart,
  onOpenAuth,
}: GenieChatViewProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [streaming, setStreaming] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [liveTrace, setLiveTrace] = useState<ToolTraceEntry[]>([]);
  const [error, setError] = useState('');
  const [voiceActive, setVoiceActive] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [savedConversations, setSavedConversations] = useState<Array<{ id: string; title: string; updatedAt: string }>>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  useEffect(() => {
    if (!token) {
      setSavedConversations([]);
      return;
    }
    api.getConversations(token).then((r) => setSavedConversations(r.conversations)).catch(() => {});
  }, [token, conversationId]);

  const loadConversation = async (id: string) => {
    if (!token || !id) return;
    setError('');
    try {
      const res = await api.getConversationMessages(token, id);
      setConversationId(id);
      setMessages(res.messages);
      const traces = res.messages.flatMap((m) => m.toolTrace || []);
      setLiveTrace(traces);
    } catch {
      setError('Unable to load saved conversation.');
    }
  };

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, streaming, statusText]);

  useEffect(() => {
    if (pendingPrompt && token && !streaming) {
      const promptToSend = pendingPrompt;
      onConsumePendingPrompt();
      void sendMessage(promptToSend);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPrompt, token]);

  const speakText = (text: string) => {
    if (!ttsEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text.slice(0, 600));
    utterance.rate = 1.0;
    window.speechSynthesis.speak(utterance);
  };

  const toggleVoiceInput = () => {
    if (voiceActive) {
      recognitionRef.current?.stop();
      setVoiceActive(false);
      return;
    }
    const SpeechRec =
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('Voice input is not supported in this browser. Try Chrome or Edge.');
      return;
    }
    const rec = new (SpeechRec as new () => {
      lang: string;
      interimResults: boolean;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
      stop: () => void;
    })();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript || '';
      if (transcript) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };
    rec.onerror = () => setVoiceActive(false);
    rec.onend = () => setVoiceActive(false);
    recognitionRef.current = rec;
    setVoiceActive(true);
    setError('');
    rec.start();
  };

  const sendMessage = async (textRaw?: string) => {
    const messageText = (textRaw ?? input).trim();
    if (!messageText || !token || streaming) return;

    setInput('');
    setError('');
    setStreaming(true);
    setStatusText('Connecting to Genie…');

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: messageText,
      createdAt: new Date().toISOString(),
    };
    const assistantMsgId = `a_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantMsgId, role: 'assistant', content: '', toolTrace: [], createdAt: new Date().toISOString() },
    ]);

    let finalAssistantText = '';
    const turnTrace: ToolTraceEntry[] = [];

    try {
      await streamGenieChat(
        token,
        { message: messageText, conversationId, localHour: new Date().getHours() },
        (evt) => {
          if (evt.conversationId) setConversationId(evt.conversationId);
          if (evt.type === 'status' && evt.message) {
            setStatusText(evt.message);
          } else if (evt.type === 'tool_start' && evt.trace) {
            setStatusText(`Calling ${evt.trace.name} via MCP…`);
          } else if (evt.type === 'tool_result' && evt.trace) {
            turnTrace.push(evt.trace);
            setLiveTrace((prev) => [...prev, evt.trace!]);
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, toolTrace: [...turnTrace] } : m))
            );
          } else if (evt.type === 'delta' && evt.text) {
            finalAssistantText += evt.text;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, content: finalAssistantText } : m))
            );
          } else if (evt.type === 'cart_updated' && evt.cart) {
            onCartUpdated(evt.cart);
          } else if (evt.type === 'done') {
            if (evt.cart) onCartUpdated(evt.cart);
            if (evt.fullText) {
              finalAssistantText = evt.fullText;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, content: evt.fullText!, toolTrace: evt.toolTrace || turnTrace }
                    : m
                )
              );
              speakText(evt.fullText);
            }
          } else if (evt.type === 'error') {
            setError(evt.message || 'Genie encountered an error.');
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId && !m.content
                  ? { ...m, content: evt.message || 'Genie encountered an error.' }
                  : m
              )
            );
          }
        }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Genie.';
      setError(msg);
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantMsgId && !m.content ? { ...m, content: msg } : m))
      );
    } finally {
      setStreaming(false);
      setStatusText('');
    }
  };

  if (!user || !token) {
    return (
      <div className="max-w-3xl mx-auto px-5 md:px-8 py-20 text-center">
        <h1 className="font-display text-3xl font-bold text-[#181615]">Chat with Genie</h1>
        <p className="text-sm text-[#615B56] mt-2 max-w-md mx-auto">
          Sign in or create an instant evaluation profile so Genie can enforce your dietary rules, allergens, and budget via the remote MCP server.
        </p>
        <button
          onClick={onOpenAuth}
          className="mt-6 px-6 py-3 text-sm font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] rounded-lg cursor-pointer"
        >
          Sign In / Start Session
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-5 md:px-8 py-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="font-display text-2xl md:text-3xl font-bold text-[#181615]">Genie Assistant</h1>
          <p className="text-xs text-[#615B56] mt-1">
            {user.diet} profile · Allergens: {user.allergens.length ? user.allergens.join(', ') : 'none'} · Budget: ₹{user.defaultBudget} · City: {user.city}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {savedConversations.length > 0 && (
            <select
              value={conversationId || ''}
              onChange={(e) => void loadConversation(e.target.value)}
              aria-label="Load past conversation"
              className="px-2.5 py-1.5 text-xs bg-white text-[#181615] border border-[#E7E4DF] rounded-lg max-w-[180px]"
            >
              <option value="">History ({savedConversations.length})</option>
              {savedConversations.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} · {c.updatedAt.slice(5, 16)}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={() => setTtsEnabled((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
              ttsEnabled ? 'bg-[#181615] text-white border-[#181615]' : 'bg-white text-[#615B56] border-[#E7E4DF]'
            }`}
          >
            {ttsEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            <span>{ttsEnabled ? 'Voice On' : 'Read Aloud'}</span>
          </button>
          <button
            onClick={() => {
              setMessages([]);
              setConversationId(undefined);
              setLiveTrace([]);
              setError('');
            }}
            className="px-3 py-1.5 text-xs font-medium bg-white text-[#615B56] hover:text-[#181615] border border-[#E7E4DF] rounded-lg cursor-pointer"
          >
            New Chat
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Main Conversation Column */}
        <section className="lg:col-span-8 bg-white border border-[#E7E4DF] rounded-xl flex flex-col h-[640px]">
          <div ref={scrollRef} className="flex-1 overflow-y-auto p-5 space-y-5">
            {messages.length === 0 ? (
              <div className="py-8 space-y-6">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[#181615]">
                    What would you like to eat today?
                  </h2>
                  <p className="text-sm text-[#615B56] mt-1">
                    Genie understands English and Hinglish, checks menus via live MCP tools, and always asks for confirmation before placing an order.
                  </p>
                  {memory?.lastRestaurant && (
                    <p className="mt-3 text-xs text-[#C84B1F] font-medium">
                      Memory: Last ordered from {memory.lastRestaurant} ({memory.recentSpice || 'medium'} spice).
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {STARTER_PROMPTS.map((p) => (
                    <button
                      key={p}
                      onClick={() => void sendMessage(p)}
                      className="text-left p-3.5 text-sm text-[#181615] bg-[#FAF9F7] hover:bg-[#F3F1ED] border border-[#E7E4DF] rounded-lg transition-colors cursor-pointer"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                      msg.role === 'user'
                        ? 'bg-[#181615] text-white'
                        : 'bg-[#FAF9F7] text-[#181615] border border-[#E7E4DF]'
                    }`}
                  >
                    {msg.content || (streaming && msg.role === 'assistant' ? 'Working…' : '')}
                  </div>
                  {msg.role === 'assistant' && msg.toolTrace && msg.toolTrace.length > 0 && (
                    <p className="mt-1.5 text-[11px] font-mono text-[#615B56]">
                      MCP calls: {msg.toolTrace.map((t) => t.name).join(' → ')}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>

          {error && (
            <div className="mx-5 mb-2 p-3 rounded-lg bg-[#FDF2EE] border border-[#F2C5B5] text-xs text-[#8E3110]">
              {error}
            </div>
          )}

          {streaming && statusText && (
            <div className="px-5 pb-2 text-xs text-[#615B56]">{statusText}</div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage();
            }}
            className="p-4 border-t border-[#E7E4DF] flex items-center gap-2"
          >
            <button
              type="button"
              onClick={toggleVoiceInput}
              aria-label={voiceActive ? 'Stop voice input' : 'Start voice input'}
              className={`p-2.5 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                voiceActive
                  ? 'bg-[#C84B1F] text-white border-[#C84B1F]'
                  : 'bg-[#FAF9F7] text-[#615B56] border-[#E7E4DF] hover:text-[#181615]'
              }`}
            >
              {voiceActive ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask Genie in English or Hinglish… e.g. Add two paneer dishes"
              className="flex-1 px-3.5 py-2.5 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
            />
            <button
              type="submit"
              disabled={streaming || !input.trim()}
              aria-label="Send message"
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] disabled:opacity-50 rounded-lg transition-colors cursor-pointer shrink-0"
            >
              <Send className="w-4 h-4" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
        </section>

        {/* Side Column: Live Cart + MCP Tool Trace */}
        <aside className="lg:col-span-4 space-y-5">
          {/* Embedded Cart Summary */}
          <div className="bg-white border border-[#E7E4DF] rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-sm font-bold text-[#181615]">Live cart</h2>
              <span className="text-xs text-[#615B56] tabular-nums">
                {cart?.itemCount || 0} item{cart?.itemCount === 1 ? '' : 's'}
              </span>
            </div>
            {!cart || cart.items.length === 0 ? (
              <p className="text-xs text-[#615B56]">Cart is currently empty.</p>
            ) : (
              <div className="space-y-3">
                <p className="text-xs font-medium text-[#615B56]">{cart.restaurantName}</p>
                <div className="divide-y divide-[#E7E4DF]">
                  {cart.items.map((item) => (
                    <div key={item.id} className="py-2 flex justify-between text-xs gap-2 tabular-nums">
                      <span className="text-[#181615]">
                        {item.quantity}× {item.dishName}
                      </span>
                      <span className="font-semibold shrink-0">₹{item.lineTotal}</span>
                    </div>
                  ))}
                </div>
                <div className="pt-2 border-t border-[#E7E4DF] flex justify-between text-sm font-bold tabular-nums">
                  <span>Total (incl. GST & fee)</span>
                  <span>₹{cart.total.toFixed(2)}</span>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={onOpenCart}
                    className="flex-1 py-2 px-3 text-xs font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] rounded-lg cursor-pointer"
                  >
                    Preview & Confirm
                  </button>
                  <button
                    onClick={() => void sendMessage('Yes, please preview my order and confirm.')}
                    disabled={streaming}
                    className="py-2 px-3 text-xs font-semibold text-[#181615] bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg cursor-pointer"
                  >
                    Say Yes
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Live MCP Tool Call Trace (G1) */}
          <div className="bg-white border border-[#E7E4DF] rounded-xl p-5">
            <div className="flex items-center gap-2 mb-3">
              <Wrench className="w-4 h-4 text-[#C84B1F]" />
              <h2 className="font-display text-sm font-bold text-[#181615]">MCP tool trace</h2>
            </div>
            {liveTrace.length === 0 ? (
              <p className="text-xs text-[#615B56] leading-relaxed">
                Tool calls executed against the remote <span className="font-mono text-[#181615]">/mcp</span> endpoint appear here in real time.
              </p>
            ) : (
              <div className="space-y-3 max-h-[340px] overflow-y-auto pr-1">
                {liveTrace
                  .slice()
                  .reverse()
                  .map((tr) => (
                    <details key={tr.id} className="bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg p-3">
                      <summary className="text-xs font-mono cursor-pointer flex items-center justify-between gap-2">
                        <span className={tr.isError ? 'text-[#8E3110] font-semibold' : 'text-[#181615] font-semibold'}>
                          {tr.name}
                        </span>
                        <span className="text-[#615B56] tabular-nums">
                          {tr.isError ? 'BLOCKED' : `${tr.durationMs}ms`}
                        </span>
                      </summary>
                      <div className="mt-2 pt-2 border-t border-[#E7E4DF] space-y-2 text-[11px] font-mono">
                        <div>
                          <span className="text-[#615B56]">args: </span>
                          <pre className="whitespace-pre-wrap break-all text-[#181615]">
                            {JSON.stringify(tr.args, null, 2)}
                          </pre>
                        </div>
                        <div>
                          <span className="text-[#615B56]">result: </span>
                          <pre className="whitespace-pre-wrap break-all max-h-40 overflow-y-auto text-[#181615]">
                            {JSON.stringify(tr.result, null, 2)}
                          </pre>
                        </div>
                      </div>
                    </details>
                  ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
