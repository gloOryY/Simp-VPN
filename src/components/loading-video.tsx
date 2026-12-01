"use client";

/** The decorative video never controls when loading ends. */
export function LoadingScreen({ label = "Загружаем приложение…", fullScreen = false }: { label?: string; fullScreen?: boolean }) {
  return <div className={`video-only-loader${fullScreen ? " video-only-loader-full" : ""}`} role="status" aria-label={label} aria-live="polite">
    <video className="video-only-loader-video" src="/media/loading.mp4" muted playsInline autoPlay loop preload="auto" aria-hidden="true" />
  </div>;
}
