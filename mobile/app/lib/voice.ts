import { ref, type Ref } from 'vue'
import { SpeechRecognition } from '@capacitor-community/speech-recognition'
import { VoiceRecorder } from 'capacitor-voice-recorder'
import { Network } from '@capacitor/network'
import type { PluginListenerHandle } from '@capacitor/core'

/** Every timing of the voice path in one place, to be tuned on a real device (Task 14). Read at call time, so it can be changed live. */
export const VOICE_TIMING = {
  /** How often the recognizer wrapper asks the plugin whether it is still listening. */
  pollMs: 120,
  /** The engine ended after producing some text: how long to wait for the final text. */
  graceMs: 400,
  /** The engine ended after speech began but before any text arrived: the final text is still on its way, wait longer. */
  graceStartedMs: 1500,
  /** After our own stop(): how long to wait for the final text event. */
  finalWaitMs: 700,
  /** MicButton cancels a hold that lasts longer than this (a lost pointer event must not leave the mic open). */
  holdMaxMs: 60_000,
}

export type VoiceResult = { text: string } | { audio: string; format: string }

/** On-device speech recognition: the primary path. Text comes back as it is recognised. */
export interface Recognizer {
  available(): Promise<boolean>
  /** Starts listening; `onPartial` gets the best text of this listening run so far (not just the new words). */
  start(onPartial: (text: string) => void): Promise<void>
  /** Stops listening and returns the final text of the run (waits for it if speech was heard). */
  stop(): Promise<string>
  /** Stops listening at once and drops whatever was heard. */
  abort(): Promise<void>
  /** The run finished by itself (the user paused) after it had produced some text. */
  onEnd(cb: () => void): void
  /** The run failed, or finished without producing any text. */
  onError(cb: (e?: unknown) => void): void
}

/** Plain audio recording: the fallback, the audio goes to n8n for transcription. */
export interface Recorder {
  start(): Promise<void>
  stop(): Promise<{ base64: string; format: string }>
  cancel(): Promise<void>
}

export interface HoldSession {
  press(): Promise<void>
  release(): Promise<VoiceResult | null>
  cancel(): Promise<void>
  partial: Ref<string>
  mode: Ref<'recognizer' | 'recorder'>
}

/** A recognizer that keeps ending without text is not going to work; give the recorder a chance after this many restarts. */
const MAX_RESTARTS = 5

const join = (parts: string[]) => parts.map((p) => p.trim()).filter(Boolean).join(' ')

/**
 * One press-and-hold of the mic button. Everything that touches the engines runs one after another
 * (`serial`), so a release that arrives while `press` is still starting the engine, or an "ended" event
 * that races with `release`, cannot interleave.
 */
export function createHoldSession(rec: Recognizer, recorder: Recorder, online: () => Promise<boolean> = async () => true): HoldSession {
  const partial = ref('')
  const mode = ref<'recognizer' | 'recorder'>('recognizer')

  let held = false
  let stopping = false // we asked the recognizer to stop; its "ended" is not a reason to restart
  let finished: string[] = [] // texts of the recognizer runs that ended while the button was held
  let current = '' // best text of the run in progress
  let restarts = 0

  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.then(fn)
    chain = p.catch(() => {})
    return p
  }

  const text = () => join([...finished, current])
  const onPartial = (t: string) => {
    if (!held || mode.value !== 'recognizer') return
    current = t
    partial.value = text()
  }
  const reset = () => {
    finished = []
    current = ''
    restarts = 0
    stopping = false
    partial.value = ''
  }

  async function toRecorder(): Promise<void> {
    stopping = true
    await rec.abort().catch(() => {}) // nothing worth waiting for: the recorder must start without delay
    stopping = false
    mode.value = 'recorder'
    await recorder.start()
  }

  async function restartRecognizer(): Promise<void> {
    if (current.trim()) finished.push(current)
    current = ''
    if (++restarts > MAX_RESTARTS) {
      if (!text()) await toRecorder()
      return
    }
    try {
      await rec.start(onPartial)
    } catch {
      if (!text()) await toRecorder()
    }
  }

  const listening = () => held && !stopping && mode.value === 'recognizer'
  rec.onEnd(() => void serial(async () => (listening() ? restartRecognizer() : undefined)).catch(() => {}))
  rec.onError(() =>
    void serial(async () => {
      if (!listening()) return
      // Nothing recognised yet: the recognizer is no use here, record audio instead. Otherwise keep what we have.
      if (!text()) await toRecorder()
      else await restartRecognizer()
    }).catch(() => {}),
  )

  return {
    partial,
    mode,

    press: () =>
      serial(async () => {
        reset()
        held = true
        try {
          let ok = false
          mode.value = 'recognizer'
          // Offline there is no point in trying the recognizer (Google's needs a connection or a language pack).
          if ((await online().catch(() => true)) && (await rec.available().catch(() => false))) {
            try {
              await rec.start(onPartial)
              ok = true
            } catch {
              /* recognizer refused to start: fall through to the recorder */
            }
          }
          if (!ok) await toRecorder()
        } catch (e) {
          held = false // not even the recorder started (e.g. no microphone permission)
          throw e
        }
      }),

    release: () =>
      serial(async (): Promise<VoiceResult | null> => {
        if (!held) return null
        held = false
        try {
          if (mode.value === 'recognizer') {
            stopping = true
            const last = await rec.stop().catch(() => '')
            const all = join([...finished, last.trim() ? last : current])
            return all ? { text: all } : null
          }
          const { base64, format } = await recorder.stop().catch(() => ({ base64: '', format: '' }))
          return base64 ? { audio: base64, format } : null
        } finally {
          stopping = false
          partial.value = ''
        }
      }),

    cancel: () =>
      serial(async () => {
        if (!held) return
        held = false
        try {
          if (mode.value === 'recognizer') {
            stopping = true
            await rec.abort().catch(() => {})
          } else {
            await recorder.cancel().catch(() => {})
          }
        } finally {
          stopping = false
          partial.value = ''
        }
      }),
  }
}

// ---------------------------------------------------------------------------------------------------
// Audio format sent to n8n, derived from what the recorder produced (R13).
// ---------------------------------------------------------------------------------------------------

/** 'audio/aac' -> 'aac', 'audio/mp4' | 'audio/x-m4a' -> 'm4a', 'audio/webm;codecs=opus' -> 'webm', anything else -> 'm4a'. */
export function audioFormat(mimeType: string): string {
  const mime = mimeType.toLowerCase()
  if (mime.includes('aac')) return 'aac'
  if (mime.includes('webm')) return 'webm'
  return 'm4a' // audio/mp4, audio/m4a, audio/x-m4a and the unknown
}

// ---------------------------------------------------------------------------------------------------
// Plugin-backed implementations. Thin on purpose: they cannot run under Vitest, the logic is in the session.
// ---------------------------------------------------------------------------------------------------

/** RECORD_AUDIO is asked for on the first press, by whichever engine gets there first. */
async function ensureRecordPermission(): Promise<void> {
  const has = await VoiceRecorder.hasAudioRecordingPermission().catch(() => ({ value: false }))
  if (has.value) return
  const asked = await VoiceRecorder.requestAudioRecordingPermission()
  if (!asked.value) throw new Error('microphone permission denied')
}

/**
 * Notes on the Android plugin (7.0.1) that shape this wrapper:
 *  - with partialResults, `start()` resolves at once and recognition errors are never reported to JS;
 *  - `stop()` never resolves its promise;
 *  - the final text arrives as one more `partialResults` event, shortly after the engine reports the end.
 * So an end is detected from the `stopped` event or by polling `isListening()`, after a short grace period for the final text.
 */
export function createRecognizer(): Recognizer {
  let endCb: () => void = () => {}
  let errorCb: (e?: unknown) => void = () => {}
  let run = 0 // identifies the listening run; late events of an older run are ignored
  let last = ''
  let started = false // the engine heard speech begin (listeningState 'started')
  let ended = false // the run finished by itself and has been reported
  let stopping = false
  let handles: PluginListenerHandle[] = []
  let poll: ReturnType<typeof setInterval> | undefined
  let ending: ReturnType<typeof setTimeout> | undefined
  let finalSeen: (() => void) | undefined

  const cleanup = () => {
    clearInterval(poll)
    clearTimeout(ending)
    ending = undefined
    handles.forEach((h) => void h.remove())
    handles = []
  }

  return {
    async available() {
      try {
        return (await SpeechRecognition.available()).available
      } catch {
        return false // e.g. the browser: no plugin implementation
      }
    },

    async start(onPartial) {
      await ensureRecordPermission()
      cleanup()
      const mine = ++run
      last = ''
      started = false
      ended = false
      stopping = false

      const scheduleEnd = () => {
        if (ending || mine !== run || stopping) return
        // No speech heard at all: the engine failed (no pack, no network, nothing said) - report at once.
        // Speech began but no text yet: the final result is still coming, give it time.
        const wait = last ? VOICE_TIMING.graceMs : started ? VOICE_TIMING.graceStartedMs : 0
        ending = setTimeout(() => {
          cleanup()
          if (mine !== run) return
          ended = true
          if (last) endCb()
          else errorCb(new Error('recognizer ended without text'))
        }, wait)
      }

      handles.push(
        await SpeechRecognition.addListener('partialResults', (data) => {
          const t = data.matches?.[0]
          if (mine !== run || !t) return
          last = t
          onPartial(t)
          finalSeen?.()
        }),
        await SpeechRecognition.addListener('listeningState', (s) => {
          if (mine !== run) return
          if (s.status === 'started') started = true
          else scheduleEnd()
        }),
      )
      await SpeechRecognition.start({ language: 'ru-RU', maxResults: 1, partialResults: true, popup: false })
      poll = setInterval(() => {
        SpeechRecognition.isListening()
          .then((s) => {
            if (!s.listening) scheduleEnd()
          })
          .catch(() => {})
      }, VOICE_TIMING.pollMs)
    },

    async stop() {
      if (ended) return last
      stopping = true
      clearInterval(poll)
      clearTimeout(ending)
      SpeechRecognition.stop().catch(() => {}) // never resolves on Android, do not await
      // Wait for the final text only if there is something to wait for: speech was heard.
      if (started || last) {
        await new Promise<void>((resolve) => {
          finalSeen = resolve
          setTimeout(resolve, VOICE_TIMING.finalWaitMs)
        })
        finalSeen = undefined
      }
      run++
      cleanup()
      return last
    },

    async abort() {
      stopping = true
      run++
      cleanup()
      finalSeen?.()
      SpeechRecognition.stop().catch(() => {})
    },

    onEnd(cb) {
      endCb = cb
    },
    onError(cb) {
      errorCb = cb
    },
  }
}

/** True unless the device reports no connection. */
export async function isOnline(): Promise<boolean> {
  try {
    return (await Network.getStatus()).connected
  } catch {
    return true
  }
}

export function createRecorder(): Recorder {
  return {
    async start() {
      await ensureRecordPermission()
      await VoiceRecorder.startRecording()
    },
    async stop() {
      const { value } = await VoiceRecorder.stopRecording()
      return { base64: value.recordDataBase64 ?? '', format: audioFormat(value.mimeType) }
    },
    async cancel() {
      await VoiceRecorder.stopRecording().catch(() => {})
    },
  }
}
