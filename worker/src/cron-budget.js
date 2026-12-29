/**
 * Cron CPU 預算：把昂貴且低頻的工作從每 5 分鐘的路徑拿掉。
 * - 攝影機清單 6 小時才重建一次（既有 slot 仍新鮮就重用）。
 * - TDX 已知失敗時，30 分鐘才重試一次，避免每 tick 打 token 與事件 feed。
 */

export const CAMERA_REUSE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const TDX_RETRY_INTERVAL_MS = 30 * 60 * 1000;

export function shouldSkipTdxFetch(previous, now = new Date()) {
  if (!previous || !previous.providers || !previous.providers.TDX) return false;
  if (previous.providers.TDX.status !== 'failed') return false;
  const attempted = Date.parse(previous.tdxAttemptAt || previous.lastFailureAt || previous.updatedAt);
  if (!Number.isFinite(attempted)) return false;
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  return current - attempted < TDX_RETRY_INTERVAL_MS;
}

export function shouldReuseCameraSnapshot(snapshot, now = new Date()) {
  if (!snapshot || !snapshot.decoded || !snapshot.decoded.header) return false;
  const generatedAt = Date.parse(snapshot.decoded.header.generatedAt || snapshot.decoded.header.fetched_at);
  if (!Number.isFinite(generatedAt)) return false;
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const age = current - generatedAt;
  return age >= 0 && age < CAMERA_REUSE_MAX_AGE_MS;
}

export function reusedCameraProviderStatus(snapshot, previousProviders = {}) {
  const fetchedAt = snapshot && snapshot.decoded && snapshot.decoded.header
    ? (snapshot.decoded.header.fetched_at || snapshot.decoded.header.generatedAt)
    : null;
  if (previousProviders.CCTV && previousProviders.CCTV.status === 'ok') {
    return { status: 'ok', fetchedAt: previousProviders.CCTV.fetchedAt || fetchedAt };
  }
  return { status: 'ok', fetchedAt };
}
