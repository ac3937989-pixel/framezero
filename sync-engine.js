/**
 * NTP-style Clock Sync & Frame-Accurate Drift Correction Engine.
 *
 * Uses 4-timestamp exchanges (t0, t1, t2, t3) to estimate clock offset
 * relative to the room host, retaining the lowest-RTT samples to reject
 * network jitter spikes across international routes.
 */
class SyncEngine {
  constructor() {
    this.samples = [];
    this.maxSamples = 12;
    this.offsetMs = 0; // hostTime - localTime
    this.rttMs = 0;
    this.lastDriftMs = 0;
    this.driftMode = 'Locked';

    // Thresholds tuned for worldwide WebRTC playback
    this.SOFT_THRESHOLD_MS = 45;
    this.HARD_THRESHOLD_MS = 380;
    this.MAX_RATE_ADJUST = 0.04; // ±4% max speed nudge (inaudible with pitch preserve)
  }

  reset() {
    this.samples = [];
    this.offsetMs = 0;
    this.rttMs = 0;
    this.lastDriftMs = 0;
    this.driftMode = 'Locked';
  }

  /**
   * Record one NTP exchange.
   * @param {number} t0 - client send time (Date.now())
   * @param {number} t1 - host receive time
   * @param {number} t2 - host send time
   * @param {number} t3 - client receive time
   */
  recordSample(t0, t1, t2, t3) {
    const rtt = Math.max(0, (t3 - t0) - (t2 - t1));
    const offset = ((t1 - t0) + (t2 - t3)) / 2;

    this.samples.push({ rtt, offset, ts: t3 });
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }

    // Use the median offset of the lowest-RTT half of samples (NTP filter)
    const sorted = [...this.samples].sort((a, b) => a.rtt - b.rtt);
    const keepCount = Math.max(1, Math.ceil(sorted.length / 2));
    const best = sorted.slice(0, keepCount);
    const offsets = best.map((s) => s.offset).sort((a, b) => a - b);

    this.offsetMs = offsets[Math.floor(offsets.length / 2)];
    this.rttMs = best.reduce((acc, s) => acc + s.rtt, 0) / best.length;
  }

  /** Current estimated host clock in epoch ms. */
  hostNow(isHost = false) {
    return isHost ? Date.now() : Date.now() + this.offsetMs;
  }

  /**
   * Calculate how far behind (negative) or ahead (positive) the local video is
   * relative to the authoritative playback state.
   */
  computeTargetTime(state, isHost = false) {
    if (!state) return 0;
    if (!state.playing) return state.mediaTime;
    const elapsedSec = (this.hostNow(isHost) - state.atHostTime) / 1000;
    return Math.max(0, state.mediaTime + elapsedSec);
  }

  /**
   * Apply smooth drift correction to an HTMLVideoElement.
   * Returns { driftMs, action, rate }.
   */
  applyDriftCorrection(video, state, isHost = false) {
    if (!video || !state || !video.src) {
      return { driftMs: 0, action: 'idle', rate: 1 };
    }

    const target = this.computeTargetTime(state, isHost);
    const driftMs = (video.currentTime - target) * 1000;
    const absDrift = Math.abs(driftMs);
    this.lastDriftMs = driftMs;

    if (!state.playing) {
      video.playbackRate = 1;
      if (absDrift > 120) {
        video.currentTime = target;
        this.driftMode = 'Snapped';
        return { driftMs, action: 'hard-seek', rate: 1 };
      }
      this.driftMode = 'Paused';
      return { driftMs, action: 'none', rate: 1 };
    }

    if (absDrift > this.HARD_THRESHOLD_MS) {
      video.playbackRate = 1;
      video.currentTime = target;
      this.driftMode = 'Hard Seek';
      return { driftMs, action: 'hard-seek', rate: 1 };
    }

    if (absDrift > this.SOFT_THRESHOLD_MS) {
      // Negative drift => we are behind => speed up slightly
      const adjust = Math.min(
        this.MAX_RATE_ADJUST,
        Math.max(-this.MAX_RATE_ADJUST, -driftMs / 2500)
      );
      const rate = Number((1 + adjust).toFixed(3));
      if (video.preservesPitch !== undefined) video.preservesPitch = true;
      video.playbackRate = rate;
      this.driftMode = driftMs < 0 ? 'Catching Up' : 'Slowing Down';
      return { driftMs, action: 'soft-rate', rate };
    }

    if (video.playbackRate !== 1) video.playbackRate = 1;
    this.driftMode = 'Locked';
    return { driftMs, action: 'locked', rate: 1 };
  }

  /**
   * Compute a safe future host timestamp for simultaneous scheduled start
   * based on the worst peer RTT in the room.
   */
  computeScheduledStartDelayMs(maxPeerRttMs = 0) {
    // At least 180ms lead time, or half RTT + 120ms safety buffer, capped at 900ms
    return Math.min(900, Math.max(180, Math.round(maxPeerRttMs / 2 + 120)));
  }
}

window.SyncEngine = SyncEngine;
