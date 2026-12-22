// ArcSite: this runs in the SSR head, even when no client module loads. Keep it self-contained.
const watchSigningStartup = () => {
  const script = document.currentScript;
  const url = new URL(location.href);
  const retry = url.searchParams.get('signingFallback');
  const local = retry === 'asset' || retry === 'timeout';
  let assetError = false;
  let notice: HTMLDivElement | undefined;

  const report = (event: string, reason: string) => {
    const endpoint = script?.getAttribute('data-report');
    if (endpoint) {
      void fetch(`${endpoint}/${event}/${reason}`, {
        method: 'POST',
        keepalive: true,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      }).catch(() => {});
    }
  };

  const onError = (event: Event) => {
    const target = event.target;
    if (target instanceof HTMLScriptElement || target instanceof HTMLLinkElement) {
      assetError = true;
    }
    // Chrome and WebKit both expose a non-null sheet even after a failed CSS request.
    if (target instanceof HTMLLinkElement && target.rel === 'stylesheet') {
      target.dataset.signingLoadFailed = 'true';
    }
  };

  const stop = () => {
    notice?.remove();
    clearTimeout(timer);
    window.removeEventListener('error', onError, true);
    window.removeEventListener('unhandledrejection', onRejection);
    window.removeEventListener('signing:ready', ready);
    window.removeEventListener('pagehide', stop);
  };

  const ready = () => {
    stop();
    if (local) {
      report('ready', retry);
    }
  };

  const onRejection = () => {
    assetError = true;
  };

  const timer = setTimeout(() => {
    if (local) {
      report('failed', retry);
      notice = document.createElement('div');
      notice.style.cssText =
        'position:fixed;inset:0;z-index:2147483647;background:white;color:#222;padding:20vh 24px;text-align:center';
      notice.setAttribute('role', 'alert');
      notice.textContent =
        document.documentElement.lang === 'fr'
          ? 'Le chargement du document prend plus de temps que prévu. Veuillez actualiser la page.'
          : 'This document is taking longer than expected to load. Please refresh the page.';
      const refresh = document.createElement('button');
      refresh.textContent = document.documentElement.lang === 'fr' ? 'Actualiser' : 'Refresh';
      refresh.style.cssText =
        'display:block;margin:20px auto;padding:8px 16px;background:#2363bf;color:white;border-radius:6px;cursor:pointer';
      refresh.onclick = () => location.reload();
      notice.append(refresh);
      (document.body || document.documentElement).append(notice);
      return;
    }

    stop();
    const reason = assetError ? 'asset' : 'timeout';
    url.searchParams.set('signingFallback', reason);
    report('retry', reason);
    location.replace(url.href);
  }, 10_000);

  window.addEventListener('error', onError, true);
  window.addEventListener('unhandledrejection', onRejection);
  window.addEventListener('signing:ready', ready);
  window.addEventListener('pagehide', stop);
};

export const signingStartupScript = `(${watchSigningStartup.toString()})();`;
