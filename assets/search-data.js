(() => {
  const search = window.SolaceSearch;
  const abortError = () => new DOMException('Aborted', 'AbortError');
  const wait = (milliseconds, signal) => new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(abortError()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, milliseconds);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });

  // Read the body inside the timeout/retry boundary, not just the headers.
  const request = async (url, signal, format = 'text') => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw abortError();
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      const timeout = setTimeout(abort, 12000);
      let delay = 500 * 2 ** attempt;
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (response.ok) {
          const body = await response[format]();
          if (signal?.aborted) throw abortError();
          return body;
        }
        const error = new Error(`Search request failed: ${response.status}`);
        error.permanent = response.status !== 429 && response.status < 500;
        const header = response.headers.get('Retry-After');
        const retryAfter = header && (Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now());
        // Don't retry earlier than the server allows or make the UI wait indefinitely.
        if (retryAfter > 5000) error.permanent = true;
        else if (retryAfter > 0) delay = retryAfter;
        throw error;
      } catch (error) {
        if (signal?.aborted) throw abortError();
        if (error.permanent || attempt === 2) throw new Error(error.message || 'Search unavailable');
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
      }
      await wait(delay, signal);
    }
  };

  const indexUrl = (source) => {
    const url = new URL(source);
    url.searchParams.set('type', 'product');
    url.searchParams.set('sort_by', 'relevance');
    url.searchParams.set('view', 'index');
    url.searchParams.delete('section_id');
    url.searchParams.delete('page');
    url.searchParams.sort();
    return url;
  };
  const cacheKey = (source) => `solace:newest:v3:${window.Shopify?.country || ''}:${window.Shopify?.currency?.active || ''}:${indexUrl(source).href}`;
  const invalidateIndex = (source) => {
    try { sessionStorage.removeItem(cacheKey(source)); } catch (_) { /* Storage is optional. */ }
  };
  const cachedIndex = (source, expectedCount) => {
    try {
      const cached = JSON.parse(sessionStorage.getItem(cacheKey(source)));
      if (cached?.expires > Date.now() && (expectedCount == null || cached.sourceCount === expectedCount)
        && Array.isArray(cached.products) && Number.isInteger(cached.excludedCount) && cached.excludedCount >= 0
        && cached.products.length + cached.excludedCount === cached.sourceCount) return cached;
    } catch (_) { /* Storage is optional. */ }
    return null;
  };

  const readIndexPage = async (source, number, signal) => {
    const url = indexUrl(source);
    url.searchParams.set('page', number);
    const data = await request(url.href, signal, 'json');
    if (!Number.isInteger(data.count) || data.count < 0 || !Array.isArray(data.products)
      || !Number.isInteger(data.pages) || data.pages < 0 || data.pages > 20
      || !Number.isInteger(data.excludedCount) || data.excludedCount < 0 || !Number.isInteger(data.scannedCount)
      || data.scannedCount < 0 || data.scannedCount > 50 || data.products.length + data.excludedCount !== data.scannedCount
      || data.products.some((product) => typeof product.id !== 'string' || !/^[a-z0-9-]+$/.test(product.handle) || !Number.isFinite(product.date))) {
      throw new Error('Invalid search index');
    }
    return data;
  };

  const loadIndex = async (source, { signal, expectedCount, force = false, firstPage } = {}) => {
    if (!force) {
      const cached = cachedIndex(source, expectedCount);
      if (cached) return cached;
    }
    const first = firstPage || await readIndexPage(source, 1, signal);
    if (first.count >= 1000) {
      const error = new Error('Please narrow your search to use newest sorting.');
      error.code = 'SEARCH_LIMIT';
      throw error;
    }
    if (expectedCount != null && first.count !== expectedCount) throw new Error('Search changed while loading. Please retry.');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) controller.abort();
    const batches = [first];
    let nextPage = 2;
    try {
      await Promise.all(Array.from({ length: Math.min(2, Math.max(0, first.pages - 1)) }, async () => {
        while (nextPage <= first.pages) {
          if (controller.signal.aborted) throw abortError();
          const number = nextPage++;
          const data = await readIndexPage(source, number, controller.signal);
          if (data.count !== first.count || data.pages !== first.pages) throw new Error('Search changed while loading. Please retry.');
          batches[number - 1] = data;
        }
      }));
      if (controller.signal.aborted) throw abortError();
    } catch (error) {
      controller.abort();
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
    const products = batches.flatMap((batch) => batch.products);
    const excludedCount = batches.reduce((total, batch) => total + batch.excludedCount, 0);
    const scannedCount = batches.reduce((total, batch) => total + batch.scannedCount, 0);
    const sorted = [...new Map(products.map((product) => [product.id, product])).values()].sort((a, b) => b.date - a.date);
    if (scannedCount !== first.count || sorted.length + excludedCount !== scannedCount) throw new Error('Incomplete search index');
    const result = { products: sorted, sourceCount: scannedCount, excludedCount, expires: Date.now() + 600000 };
    try { sessionStorage.setItem(cacheKey(source), JSON.stringify(result)); } catch (_) { /* Storage is optional. */ }
    return result;
  };

  // The drawer and results page use the same preferred-query/fallback policy.
  const resolveCount = async (source, query, signal) => {
    const preferred = search.preferredQuery(query);
    const resolved = await search.resolveQuery(query, async (term) => {
      const url = new URL(source);
      url.searchParams.set('q', term);
      const cached = cachedIndex(url);
      if (cached) return { count: cached.sourceCount, visibleCount: cached.products.length };
      const first = await readIndexPage(url, 1, signal);
      // The generated query excludes hidden products server-side, so its total
      // needs no full scan. Free-text fallbacks keep the customer's query intact.
      if (!first.count || (term === preferred && preferred !== query.trim() && !first.excludedCount)) {
        return { count: first.count, visibleCount: first.count };
      }
      const index = await loadIndex(url, { signal, firstPage: first });
      return { count: index.sourceCount, visibleCount: index.products.length };
    });
    return resolved.result.visibleCount;
  };

  const applyVisibleCount = (page, count) => {
    page.dataset.visibleResultsCount = count;
    const heading = page.querySelector('.js-search-count');
    if (heading) heading.textContent = count;
    const form = document.querySelector('[data-module-drawers-drawer="search-filters"] [data-collection-filter-app-form]');
    form?.dispatchEvent(new CustomEvent('search:visible-count', { detail: { count } }));
    search.updateMetadata?.(page);
  };
  Object.assign(search, { request, loadIndex, invalidateIndex, resolveCount, applyVisibleCount });
})();
