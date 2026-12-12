type PlaybackPosition = {
  currentTime: number;
  duration: number;
  ended: boolean;
  paused: boolean;
  seeking: boolean;
};

/** Some media backends stop nanoseconds short of duration without emitting ended. */
export function froggyClipCompleted(video: PlaybackPosition): boolean {
  if (video.seeking || !Number.isFinite(video.duration) || video.duration <= 0 || !Number.isFinite(video.currentTime)) return false;
  return video.ended || (
    !video.paused &&
    Math.abs(video.duration - video.currentTime) <= 0.000001
  );
}

/** A decoder reset can arrive after a paused source change appeared to seek.
 * Allow half a slider step for media-clock rounding. Never fight an active seek. */
export function froggyPausedSeekTarget(video: PlaybackPosition, requested: number): number | null {
  if (!video.paused || video.seeking || !Number.isFinite(video.duration) || video.duration <= 0 ||
      !Number.isFinite(video.currentTime) || !Number.isFinite(requested) || requested < 0) return null;
  const target = Math.min(requested, Math.max(0, video.duration - .001));
  return Math.abs(video.currentTime - target) > .02 ? target : null;
}
