export function Footer() {
  return (
    <footer className="app-footer">
      <div className="footer-inner">
        <p className="footer-legal">
          <strong>Legal &amp; Non-DRM Notice:</strong> Universal Video Downloader is designed solely
          for saving public, authorized, non-DRM media that you have the right to download. It does
          not bypass DRM (Widevine, FairPlay, PlayReady) or access controls, contains zero ads or
          analytics trackers, and keeps cookies strictly local.
        </p>
        <div className="footer-meta">
          <span>Zero Ads · Zero Tracking</span>
          <span>Short-Lived Download Tickets</span>
          <span>App-Shell-Only Offline PWA</span>
        </div>
      </div>
    </footer>
  );
}
