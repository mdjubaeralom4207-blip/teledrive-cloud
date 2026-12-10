const DEFAULT_ORIGIN = 'https://teledrive-cloud.onrender.com';

const ROUTE_META = {
  '/': {
    title: 'TeleDrive Cloud — Free Unlimited Cloud Storage, 2GB Uploads & 4K Streaming',
    description:
      'TeleDrive Cloud turns your Telegram account into free unlimited encrypted cloud storage. Upload 2GB files and full folders from PC or Android APK, stream 4K videos instantly, and share with password & expiry controls.',
    robots: 'index, follow',
    canonicalPath: '/',
  },
  '/android-apk': {
    title: 'Download TeleDrive Cloud Android APK — Free Unlimited Cloud Storage App',
    description:
      'Download the official TeleDrive Cloud Android APK for background folder uploads, 2GB resumable transfers, notification bar pause/resume controls, Share Sheet integration, and 4K streaming.',
    robots: 'index, follow',
    canonicalPath: '/android-apk',
  },
  '/compare': {
    title: 'TeleDrive Cloud vs Google Drive, MEGA & TeraBox — Free Unlimited Storage Comparison',
    description:
      'Compare TeleDrive Cloud against Google Drive, MEGA, and TeraBox across free storage caps, 2GB single-file uploads, full folder uploads, 4K streaming, ads, and data privacy.',
    robots: 'index, follow',
    canonicalPath: '/compare',
  },
  '/privacy': {
    title: 'Privacy Policy — TeleDrive Cloud',
    description:
      'Learn how TeleDrive Cloud encrypts your Telegram MTProto session with AES-256-GCM, stores files strictly inside your own Telegram account, and supports two-way permanent deletion.',
    robots: 'index, follow',
    canonicalPath: '/privacy',
  },
  '/terms': {
    title: 'Terms of Service — TeleDrive Cloud',
    description:
      'Read the TeleDrive Cloud Terms of Service covering free unlimited Telegram cloud storage, account security, share link responsibility, and service usage.',
    robots: 'index, follow',
    canonicalPath: '/terms',
  },
  '/auth': {
    title: 'Sign In or Create Free Account — TeleDrive Cloud',
    description:
      'Sign in or create a free TeleDrive Cloud account to connect your Telegram and start uploading 2GB files, full folders, and streaming 4K video with zero storage limits.',
    robots: 'index, follow',
    canonicalPath: '/auth',
  },
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizePath(reqPath) {
  const raw = String(reqPath || '/').split('?')[0].trim();
  if (!raw || raw === '/') return '/';
  const cleaned = raw.replace(/\/+$/, '');
  return cleaned || '/';
}

function resolveRouteMeta(reqPath) {
  const pathKey = normalizePath(reqPath);
  const lowerKey = pathKey.toLowerCase();

  if (ROUTE_META[lowerKey]) {
    return ROUTE_META[lowerKey];
  }

  if (lowerKey === '/drive' || lowerKey.startsWith('/drive/') || lowerKey === '/settings' || lowerKey.startsWith('/settings/')) {
    return {
      title: 'My Drive — TeleDrive Cloud',
      description: 'Private TeleDrive Cloud workspace.',
      robots: 'noindex, nofollow',
      canonicalPath: lowerKey,
    };
  }

  if (lowerKey.startsWith('/s/') || lowerKey.startsWith('/sf/')) {
    return {
      title: 'Shared Link — TeleDrive Cloud',
      description: 'View or download a file or folder shared securely via TeleDrive Cloud.',
      robots: 'noindex, nofollow',
      canonicalPath: pathKey,
    };
  }

  // Fallback for unknown paths that SPA redirects to '/'
  return {
    ...ROUTE_META['/'],
    robots: 'noindex, follow',
  };
}

function getSafeOrigin(appOrigin) {
  try {
    if (appOrigin) {
      return new URL(appOrigin).origin;
    }
  } catch {
    // ignore malformed origin
  }
  return DEFAULT_ORIGIN;
}

function renderSeoHtml(templateHtml, reqPath, appOrigin = DEFAULT_ORIGIN) {
  const meta = resolveRouteMeta(reqPath);
  const origin = getSafeOrigin(appOrigin);
  const canonicalUrl = `${origin}${meta.canonicalPath === '/' ? '/' : meta.canonicalPath}`;
  const ogImageUrl = `${origin}/og-image.png`;

  const safeTitle = escapeHtml(meta.title);
  const safeDesc = escapeHtml(meta.description);
  const safeRobots = escapeHtml(meta.robots);
  const safeUrl = escapeHtml(canonicalUrl);
  const safeOgImage = escapeHtml(ogImageUrl);

  let html = templateHtml;

  html = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${safeTitle}</title>`);
  html = html.replace(
    /<meta\s+name="description"[\s\S]*?\/>/i,
    () => `<meta name="description" content="${safeDesc}" />`
  );
  html = html.replace(
    /<meta\s+name="robots"[\s\S]*?\/>/i,
    () => `<meta name="robots" content="${safeRobots}" />`
  );
  html = html.replace(
    /<link\s+rel="canonical"[\s\S]*?\/>/i,
    () => `<link rel="canonical" href="${safeUrl}" />`
  );
  html = html.replace(
    /<meta\s+property="og:title"[\s\S]*?\/>/i,
    () => `<meta property="og:title" content="${safeTitle}" />`
  );
  html = html.replace(
    /<meta\s+property="og:description"[\s\S]*?\/>/i,
    () => `<meta property="og:description" content="${safeDesc}" />`
  );
  html = html.replace(
    /<meta\s+property="og:url"[\s\S]*?\/>/i,
    () => `<meta property="og:url" content="${safeUrl}" />`
  );
  html = html.replace(
    /<meta\s+property="og:image"\s+content="[^"]*"\s*\/>/i,
    () => `<meta property="og:image" content="${safeOgImage}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:title"[\s\S]*?\/>/i,
    () => `<meta name="twitter:title" content="${safeTitle}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:description"[\s\S]*?\/>/i,
    () => `<meta name="twitter:description" content="${safeDesc}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/>/i,
    () => `<meta name="twitter:image" content="${safeOgImage}" />`
  );

  return html;
}

module.exports = {
  renderSeoHtml,
  resolveRouteMeta,
};
