'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Mic, MicOff, Phone, PhoneOff, X } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import {
  createIncomingPeer,
  createOutgoingPeer,
  startRingback,
  startRingtone,
  type ActivePeer,
} from '@/lib/calls/peer';
import {
  formatDuration,
  isLive,
  isStillRinging,
  RING_TIMEOUT_MS,
  type WhatsAppCall,
} from '@/lib/calls/types';
import { createClient } from '@/lib/supabase/client';

export interface CallContact {
  id: string;
  name: string;
}

interface CallingContextValue {
  /** False for coexistence numbers — hide everything about calling. */
  available: boolean;
  /** Available and switched on by an admin. */
  enabled: boolean;
  /** First check finished. */
  loaded: boolean;
  /** Re-read the state; `live` re-checks the number with Meta. */
  refresh: (live?: boolean) => Promise<void>;
  /** Call a customer who has allowed it (see CallButton). */
  startCall: (contact: CallContact) => void;
  /** Bumps whenever a call is added or changes, so lists can reload. */
  revision: number;
}

const CallingContext = createContext<CallingContextValue>({
  available: false,
  enabled: false,
  loaded: false,
  refresh: async () => {},
  startCall: () => {},
  revision: 0,
});

export const useCalling = () => useContext(CallingContext);

/** Backstop for a missed Realtime event while a call is on screen. */
const POLL_MS = 5000;
const PRE_ACCEPT_WAIT_MS = 3000;
/** Stop ringing the customer if WhatsApp hasn't already. */
const DIAL_TIMEOUT_MS = 75_000;

async function post<T>(
  url: string,
  payload: unknown,
  keepalive = false
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? 'Request failed');
  return body as T;
}

const callAction = (id: string, action: string, sdp?: string) =>
  post<{ sdp_offer?: string; sdp_answer?: string }>(
    `/api/whatsapp/calls/${id}`,
    { action, sdp },
    // Lets a hang-up finish while the tab is closing.
    action === 'end' || action === 'release'
  );

interface ActiveCall {
  title: string;
  /** `connecting`: answering a customer. `dialing` / `ringing`: calling one. */
  phase: 'connecting' | 'dialing' | 'ringing' | 'in_progress';
  answeredAt: number | null;
}

/**
 * Mounted once in the dashboard shell: tells the rest of the UI whether
 * calling exists for this account, and shows the incoming / ongoing call
 * card on every page.
 */
export function CallProvider({ children }: { children: ReactNode }) {
  const { accountId, canSendMessages } = useAuth();
  const [state, setState] = useState({
    available: false,
    enabled: false,
    loaded: false,
  });
  const [revision, setRevision] = useState(0);

  const refresh = useCallback(async (live = false) => {
    try {
      const res = await fetch(
        `/api/whatsapp/calling${live ? '?refresh=1' : ''}`,
        {
          cache: 'no-store',
        }
      );
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      setState({
        available: !!body.available,
        enabled: !!body.enabled,
        loaded: true,
      });
    } catch {
      setState((prev) => ({ ...prev, loaded: true }));
    }
  }, []);

  useEffect(() => {
    if (accountId) refresh();
  }, [accountId, refresh]);

  const onChange = useCallback(() => setRevision((n) => n + 1), []);
  // Filled in by the widget, which owns the microphone and connection.
  const dialRef = useRef<((contact: CallContact) => void) | null>(null);
  const startCall = useCallback(
    (contact: CallContact) => dialRef.current?.(contact),
    []
  );
  const value = useMemo(
    () => ({ ...state, refresh, startCall, revision }),
    [state, refresh, startCall, revision]
  );

  return (
    <CallingContext.Provider value={value}>
      {children}
      {state.enabled && accountId && canSendMessages ? (
        <CallWidget
          accountId={accountId}
          onChange={onChange}
          dialRef={dialRef}
        />
      ) : null}
    </CallingContext.Provider>
  );
}

function CallWidget({
  accountId,
  onChange,
  dialRef,
}: {
  accountId: string;
  onChange: () => void;
  dialRef: RefObject<((contact: CallContact) => void) | null>;
}) {
  const t = useTranslations('Calls');
  const [ringing, setRinging] = useState<WhatsAppCall[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<ActiveCall | null>(null);
  const [muted, setMuted] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const audioRef = useRef<HTMLAudioElement>(null);
  const peerRef = useRef<ActivePeer | null>(null);
  // The call this tab owns; readable from async callbacks.
  const activeIdRef = useRef<string | null>(null);
  // The call we're placing, from click to hang-up. It starts before the
  // server has given the call an id.
  const dialAttemptRef = useRef<symbol | null>(null);
  const answerAppliedRef = useRef(false);

  const cleanup = useCallback(() => {
    peerRef.current?.close();
    peerRef.current = null;
    activeIdRef.current = null;
    dialAttemptRef.current = null;
    answerAppliedRef.current = false;
    if (audioRef.current) audioRef.current.srcObject = null;
    setActive(null);
    setMuted(false);
  }, []);

  /** Apply a change to the call we placed. */
  const applyOutbound = useCallback(
    async (row: WhatsAppCall) => {
      if (row.status === 'no_answer') toast.info(t('noAnswer'));
      else if (row.status === 'rejected') toast.info(t('customerDeclined'));
      else if (row.status === 'failed')
        toast.error(row.error || t('actionFailed'));
      if (!isLive(row.status)) return cleanup();

      if (row.status === 'ringing' || row.status === 'in_progress') {
        const phase = row.status;
        setActive(
          (prev) =>
            prev && {
              ...prev,
              phase,
              answeredAt:
                phase === 'in_progress'
                  ? (prev.answeredAt ?? Date.now())
                  : prev.answeredAt,
            }
        );
      }

      const peer = peerRef.current;
      if (
        !row.answer_ready ||
        answerAppliedRef.current ||
        !peer ||
        !('applyAnswer' in peer)
      ) {
        return;
      }
      answerAppliedRef.current = true;
      try {
        const { sdp_answer } = await callAction(row.id, 'get_answer');
        if (peerRef.current === peer) await peer.applyAnswer(sdp_answer!);
      } catch (err) {
        if (activeIdRef.current !== row.id) return;
        console.error('[calls] could not connect audio:', err);
        toast.error(t('connectionLost'));
        void callAction(row.id, 'end').catch(() => {});
        cleanup();
      }
    },
    [cleanup, t]
  );

  /** Bring local state in line with a call row from the server. */
  const applyRow = useCallback(
    (row: WhatsAppCall) => {
      setRinging((prev) => {
        const rest = prev.filter((c) => c.id !== row.id);
        return isStillRinging(row) ? [...rest, row] : rest;
      });
      if (row.id !== activeIdRef.current) return;
      if (row.direction === 'outbound') void applyOutbound(row);
      else if (!isLive(row.status)) cleanup();
    },
    [applyOutbound, cleanup]
  );

  const sync = useCallback(async () => {
    const supabase = createClient();
    const { data } = await supabase
      .from('whatsapp_calls')
      .select('*')
      .eq('account_id', accountId)
      .eq('direction', 'inbound')
      .eq('status', 'ringing')
      .gte('started_at', new Date(Date.now() - RING_TIMEOUT_MS).toISOString());
    if (data) setRinging(data as WhatsAppCall[]);

    const activeId = activeIdRef.current;
    if (activeId) {
      const { data: row } = await supabase
        .from('whatsapp_calls')
        .select('*')
        .eq('id', activeId)
        .maybeSingle();
      if (row) applyRow(row as WhatsAppCall);
    }
  }, [accountId, applyRow]);

  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel(`whatsapp-calls-${accountId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'whatsapp_calls',
          filter: `account_id=eq.${accountId}`,
        },
        (payload) => {
          onChange();
          if (payload.eventType !== 'DELETE')
            applyRow(payload.new as WhatsAppCall);
        }
      )
      // Also runs after a reconnect, picking up calls that rang meanwhile.
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void sync();
      });
    return () => {
      supabase.removeChannel(channel);
    };
  }, [accountId, applyRow, onChange, sync]);

  const nameOf = (c: WhatsAppCall) =>
    c.caller_name || c.caller_phone || t('unknownCaller');

  const incoming = ringing.filter(
    (c) => !hidden.has(c.id) && isStillRinging(c, now)
  );
  const onScreen = incoming.length > 0 || active !== null;

  useEffect(() => {
    if (!onScreen) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => void sync(), POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [onScreen, sync]);

  const shouldRing = incoming.length > 0 && !active;
  useEffect(() => {
    if (shouldRing) return startRingtone();
  }, [shouldRing]);

  const phase = active?.phase;
  const waiting = phase === 'dialing' || phase === 'ringing';
  useEffect(() => {
    if (phase === 'ringing') return startRingback();
  }, [phase]);

  // Closing the tab must hang up, or the customer is left on a dead line.
  useEffect(() => {
    if (!phase) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    const leave = () => {
      const id = activeIdRef.current;
      if (id)
        void callAction(id, phase === 'connecting' ? 'release' : 'end').catch(
          () => {}
        );
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('pagehide', leave);
    };
  }, [phase]);

  // Leaving the dashboard inside the app (e.g. signing out) unmounts us.
  useEffect(
    () => () => {
      const id = activeIdRef.current;
      if (id) void callAction(id, 'end').catch(() => {});
      peerRef.current?.close();
    },
    []
  );

  /** Peer events that are the same whichever side called. */
  const peerEvents = (isCurrent: () => boolean) => ({
    onRemoteStream: (stream: MediaStream) => {
      if (!audioRef.current) return;
      audioRef.current.srcObject = stream;
      void audioRef.current.play().catch(() => {});
    },
    onLost: () => {
      if (!isCurrent()) return;
      toast.error(t('connectionLost'));
      const id = activeIdRef.current;
      if (id) void callAction(id, 'end').catch(() => {});
      cleanup();
    },
  });

  const openMic = async () => {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch {
      throw new Error(t('micDenied'));
    }
  };

  const dial = async (contact: CallContact) => {
    if (activeIdRef.current || dialAttemptRef.current) {
      toast.info(t('alreadyInCall'));
      return;
    }
    const attempt = Symbol('dial');
    dialAttemptRef.current = attempt;
    const current = () => dialAttemptRef.current === attempt;
    setActive({ title: contact.name, phase: 'dialing', answeredAt: null });
    try {
      const mic = await openMic();
      const peer = await createOutgoingPeer({ mic, ...peerEvents(current) });
      if (!current()) return peer.close();
      peerRef.current = peer;

      const { id } = await post<{ id: string }>('/api/whatsapp/calls', {
        contact_id: contact.id,
        sdp: peer.offerSdp,
      });
      if (!current()) {
        // Cancelled while the request was on its way.
        await callAction(id, 'end').catch(() => {});
        return;
      }
      activeIdRef.current = id;
      // The first updates may have come before we knew the id.
      void sync();
    } catch (err) {
      if (!current()) return;
      toast.error(err instanceof Error ? err.message : t('actionFailed'));
      cleanup();
    }
  };

  useEffect(() => {
    dialRef.current = (contact) => void dial(contact);
    return () => {
      dialRef.current = null;
    };
  });

  const answer = async (call: WhatsAppCall) => {
    if (activeIdRef.current || dialAttemptRef.current) return;
    activeIdRef.current = call.id;
    setActive({ title: nameOf(call), phase: 'connecting', answeredAt: null });
    let claimed = false;
    let acceptSent = false;
    // False once the call ended while we were still connecting.
    const current = () => activeIdRef.current === call.id;

    let mic: MediaStream | null = null;
    try {
      // Microphone first: without it, a colleague should get the call.
      mic = await openMic();

      const { sdp_offer } = await callAction(call.id, 'claim');
      claimed = true;
      const peer = await createIncomingPeer({
        offerSdp: sdp_offer!,
        mic,
        ...peerEvents(current),
      });
      if (!current()) return peer.close();
      peerRef.current = peer;

      // Connecting audio before accepting avoids clipping the first words.
      // Optional: if it fails, accept still works.
      try {
        await callAction(call.id, 'pre_accept', peer.answerSdp);
        await peer.waitConnected(PRE_ACCEPT_WAIT_MS);
      } catch {}
      if (!current()) return;

      acceptSent = true;
      await callAction(call.id, 'accept', peer.answerSdp);
      if (!current()) return;
      await peer.startMic();
      setActive((prev) => prev && { ...prev, phase: 'in_progress', answeredAt: Date.now() });
    } catch (err) {
      mic?.getTracks().forEach((track) => track.stop());
      // Before accept a colleague can still take it. After, the server may
      // have connected the call even though we got no reply: hang up.
      if (claimed) {
        void callAction(call.id, acceptSent ? 'end' : 'release').catch(
          () => {}
        );
      }
      if (current()) {
        toast.error(err instanceof Error ? err.message : t('actionFailed'));
        cleanup();
      }
      void sync();
    }
  };

  const decline = async (call: WhatsAppCall) => {
    setRinging((prev) => prev.filter((c) => c.id !== call.id));
    try {
      await callAction(call.id, 'reject');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('actionFailed'));
    }
  };

  const hangUp = async () => {
    const id = activeIdRef.current;
    cleanup();
    // No id yet: dial() ends the call as soon as it learns the id.
    if (!id) return;
    try {
      await callAction(id, 'end');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('actionFailed'));
    }
  };

  // The hang-up webhook normally ends an unanswered call well before this.
  const hangUpRef = useRef(hangUp);
  useEffect(() => {
    hangUpRef.current = hangUp;
  });
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => void hangUpRef.current(), DIAL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  return (
    <>
      <audio ref={audioRef} autoPlay className="hidden" />
      <div className="fixed top-16 left-1/2 z-50 flex w-80 -translate-x-1/2 max-w-[calc(100vw-2rem)] flex-col gap-3">
        {incoming.map((call) => (
          <div
            key={call.id}
            role="alertdialog"
            aria-label={t('incoming')}
            className="border-border bg-popover text-popover-foreground rounded-xl border p-4 shadow-lg"
          >
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-muted-foreground text-xs">{t('incoming')}</p>
                <p className="truncate text-sm font-semibold">{nameOf(call)}</p>
                {call.caller_name && call.caller_phone ? (
                  <p className="text-muted-foreground truncate text-xs">
                    {call.caller_phone}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                aria-label={t('hide')}
                title={t('hide')}
                onClick={() => setHidden((prev) => new Set(prev).add(call.id))}
                className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-md p-1"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="mt-3 flex gap-2">
              <Button
                className="flex-1 bg-emerald-600 text-white hover:bg-emerald-700"
                onClick={() => answer(call)}
                disabled={active !== null}
              >
                <Phone className="size-4" />
                {t('answer')}
              </Button>
              <Button
                variant="destructive"
                className="flex-1"
                onClick={() => decline(call)}
              >
                <PhoneOff className="size-4" />
                {t('decline')}
              </Button>
            </div>
          </div>
        ))}

        {active ? (
          <div
            role="region"
            aria-label={t('ongoing')}
            className="bg-popover text-popover-foreground rounded-xl border border-emerald-500/40 p-4 shadow-lg"
          >
            <p className="truncate text-sm font-semibold">{active.title}</p>
            <p className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs tabular-nums">
              {active.answeredAt === null ? (
                <>
                  <Loader2 className="size-3 animate-spin" />
                  {t(
                    active.phase === 'in_progress' ? 'connecting' : active.phase
                  )}
                </>
              ) : (
                formatDuration((now - active.answeredAt) / 1000)
              )}
            </p>
            {active.phase !== 'connecting' ? (
              <div className="mt-3 flex gap-2">
                <Button
                  variant="outline"
                  className="flex-1"
                  aria-pressed={muted}
                  onClick={() => {
                    peerRef.current?.setMuted(!muted);
                    setMuted(!muted);
                  }}
                >
                  {muted ? (
                    <MicOff className="size-4" />
                  ) : (
                    <Mic className="size-4" />
                  )}
                  {muted ? t('unmute') : t('mute')}
                </Button>
                <Button
                  variant="destructive"
                  className="flex-1"
                  onClick={hangUp}
                >
                  <PhoneOff className="size-4" />
                  {t('hangUp')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
