(() => {
  const local = performance.getEntriesByType('resource').map(e => new URL(e.name))
    .filter(u => u.origin === location.origin && !u.pathname.endsWith('/version.json'));
  const scripts = local.filter(u => u.pathname.includes('/assets/'));
  const version = scripts[0]?.pathname.split('/assets/')[1].split('/')[0];
  const files = local.filter(u => /\/(terrain|forest|chunks|textures|audio|models|draco)\//.test(u.pathname));
  const preloads = [...document.querySelectorAll('link[rel=preload]')].map(e => e.href);
  if (!version || !scripts.some(u => u.pathname.endsWith('.css')) ||
      scripts.some(u => !u.pathname.includes('/assets/' + version + '/')) ||
      !files.some(u => u.pathname.includes('/chunks/')) ||
      files.some(u => u.searchParams.get('v') !== version) ||
      preloads.length !== 5 || preloads.some(href => files.filter(u => u.href === href).length !== 1)) {
    throw Error('Inconsistent build URLs: ' + local.join(', '));
  }
  return {version, bundles:scripts.length, files:files.length, preloads:preloads.length};
})()
