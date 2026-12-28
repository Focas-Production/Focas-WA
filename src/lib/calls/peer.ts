/**
 * Browser side of one WhatsApp call (audio only).
 *
 * Meta is ICE-lite on public addresses, so we need no STUN/TURN server:
 * our outgoing checks open the path.
 */
interface CallPeer {
  setMuted: (muted: boolean) => void
  close: () => void
}

export interface IncomingPeer extends CallPeer {
  /** Our SDP answer, ready to send to Meta. */
  answerSdp: string
  /** Resolves once audio can flow, or after `ms`; never rejects. */
  waitConnected: (ms: number) => Promise<void>
  /** Start sending the microphone. Meta wants no audio before `accept`. */
  startMic: () => Promise<void>
}

export interface OutgoingPeer extends CallPeer {
  /** Our SDP offer, ready to send to Meta. */
  offerSdp: string
  /** Apply Meta's answer; audio flows from here on. */
  applyAnswer: (sdp: string) => Promise<void>
}

export type ActivePeer = IncomingPeer | OutgoingPeer

interface PeerArgs {
  /** Owned by the peer: stopped by close() and on failure. */
  mic: MediaStream
  onRemoteStream: (stream: MediaStream) => void
  /** The audio connection broke and won't recover. */
  onLost: () => void
}

const ICE_GATHER_MS = 1500

function waitFor(
  pc: RTCPeerConnection,
  event: 'icegatheringstatechange' | 'connectionstatechange',
  done: () => boolean,
  ms: number,
): Promise<void> {
  if (done()) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      pc.removeEventListener(event, check)
      resolve()
    }
    const check = () => {
      if (done()) finish()
    }
    const timer = setTimeout(finish, ms)
    pc.addEventListener(event, check)
  })
}

function open(args: PeerArgs) {
  const pc = new RTCPeerConnection()
  const track = args.mic.getAudioTracks()[0]
  pc.ontrack = (e) => args.onRemoteStream(e.streams[0] ?? new MediaStream([e.track]))
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') args.onLost()
  }
  return {
    pc,
    track,
    setMuted: (muted: boolean) => {
      track.enabled = !muted
    },
    close: () => {
      pc.onconnectionstatechange = null
      pc.close()
      args.mic.getTracks().forEach((t) => t.stop())
    },
  }
}

const gathered = (pc: RTCPeerConnection) =>
  waitFor(
    pc,
    'icegatheringstatechange',
    () => pc.iceGatheringState === 'complete',
    ICE_GATHER_MS,
  )

/** Answer a customer's call. */
export async function createIncomingPeer(
  args: PeerArgs & { offerSdp: string },
): Promise<IncomingPeer> {
  const { pc, track, setMuted, close } = open(args)
  try {
    await pc.setRemoteDescription({ type: 'offer', sdp: args.offerSdp })
    // Attach the mic so the answer says "sendrecv", then hold it back.
    const sender = pc.addTrack(track, args.mic)
    await pc.setLocalDescription(await pc.createAnswer())
    await sender.replaceTrack(null)
    await gathered(pc)
    return {
      answerSdp: pc.localDescription!.sdp,
      waitConnected: (ms) =>
        waitFor(pc, 'connectionstatechange', () => pc.connectionState === 'connected', ms),
      startMic: () => sender.replaceTrack(track),
      setMuted,
      close,
    }
  } catch (err) {
    close()
    throw err
  }
}

/** Call a customer. */
export async function createOutgoingPeer(args: PeerArgs): Promise<OutgoingPeer> {
  const { pc, track, setMuted, close } = open(args)
  try {
    pc.addTrack(track, args.mic)
    await pc.setLocalDescription(await pc.createOffer())
    await gathered(pc)
    return {
      offerSdp: pc.localDescription!.sdp,
      applyAnswer: (sdp) => pc.setRemoteDescription({ type: 'answer', sdp }),
      setMuted,
      close,
    }
  } catch (err) {
    close()
    throw err
  }
}

interface Tone {
  frequency: number
  /** Seconds from the start of each repeat. */
  at: number
  duration: number
  volume: number
}

/** Repeat some beeps. Returns a stop function; silent if autoplay is blocked. */
function playTones(tones: Tone[], everyMs: number): () => void {
  let ctx: AudioContext
  try {
    ctx = new AudioContext()
  } catch {
    return () => {}
  }
  const play = () => {
    for (const tone of tones) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      const start = ctx.currentTime + tone.at
      const end = start + tone.duration
      osc.frequency.value = tone.frequency
      gain.gain.setValueAtTime(0, start)
      gain.gain.linearRampToValueAtTime(tone.volume, start + 0.03)
      gain.gain.setValueAtTime(tone.volume, end - 0.05)
      gain.gain.linearRampToValueAtTime(0, end)
      osc.connect(gain).connect(ctx.destination)
      osc.start(start)
      osc.stop(end)
    }
  }
  play()
  const timer = setInterval(play, everyMs)
  return () => {
    clearInterval(timer)
    void ctx.close()
  }
}

/** Someone is calling us. */
export const startRingtone = () =>
  playTones(
    [
      { frequency: 440, at: 0, duration: 0.4, volume: 0.15 },
      { frequency: 554, at: 0.45, duration: 0.4, volume: 0.15 },
    ],
    2500,
  )

/** The customer's phone is ringing. */
export const startRingback = () =>
  playTones([{ frequency: 425, at: 0, duration: 1, volume: 0.06 }], 4000)
