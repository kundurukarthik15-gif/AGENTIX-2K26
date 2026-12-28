export function isNativeFullscreen(): boolean {
  const doc = document as Document & {
    webkitFullscreenElement?: Element | null;
    mozFullScreenElement?: Element | null;
    msFullscreenElement?: Element | null;
  };
  return Boolean(
    document.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement
  );
}

export function isFullscreenSupported(): boolean {
  const doc = document as Document & {
    webkitFullscreenEnabled?: boolean;
  };
  return Boolean(
    typeof document.documentElement?.requestFullscreen === 'function' &&
      (document.fullscreenEnabled !== false || doc.webkitFullscreenEnabled)
  );
}

export async function enterFullscreen(): Promise<{ entered: boolean; restricted: boolean }> {
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  if (isNativeFullscreen()) {
    return { entered: true, restricted: false };
  }
  try {
    if (typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen();
      return { entered: true, restricted: false };
    }
    if (typeof el.webkitRequestFullscreen === 'function') {
      await el.webkitRequestFullscreen();
      return { entered: isNativeFullscreen(), restricted: !isNativeFullscreen() };
    }
    return { entered: false, restricted: true };
  } catch {
    // Embedded iframes or browser settings may disallow native fullscreen
    return { entered: false, restricted: true };
  }
}

export async function exitFullscreen(): Promise<void> {
  const doc = document as Document & {
    webkitExitFullscreen?: () => Promise<void> | void;
  };
  try {
    if (isNativeFullscreen()) {
      if (typeof document.exitFullscreen === 'function') {
        await document.exitFullscreen();
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        await doc.webkitExitFullscreen();
      }
    }
  } catch {
    // Ignore exit errors
  }
}
