(() => {
  const routesRoot = () => window.Shopify?.routes?.root || '/';

  const escapeHtml = (value) =>
    String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');

  const termUrl = (item) => {
    const url = new URL(item.url || `${routesRoot()}search?q=${encodeURIComponent(item.text)}`, window.location.origin);
    url.searchParams.delete('type');
    return `${url.pathname}${url.search}`;
  };

  const updateSearchMetadata = (page) => {
    const count = Number.parseInt(page.dataset.visibleResultsCount ?? page.dataset.resultsCount, 10);
    if (!Number.isFinite(count) || count < 0) return;

    const updateCount = (title) =>
      title.replace(/^(Search:\s*)\d+(\s+)results?\b/i, (_, prefix, spacing) =>
        `${prefix}${count}${spacing}${count === 1 ? 'result' : 'results'}`
      );

    document.title = updateCount(document.title);
    const ogTitle = document.querySelector('meta[property="og:title"]');
    if (ogTitle) {
      ogTitle.setAttribute('content', updateCount(ogTitle.getAttribute('content') || ''));
    }
  };

  const updateSearchLinks = (page, url, searchQuery) => {
    const query = url.searchParams.get('q') || '';
    page.querySelectorAll('.collection-pagination a').forEach((link) => {
      const nextUrl = new URL(link.getAttribute('href'), window.location.origin);
      nextUrl.searchParams.set('q', query);
      nextUrl.searchParams.delete('type');
      nextUrl.searchParams.delete('section_id');
      link.href = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`;
    });

    const form = document.querySelector('[data-module-drawers-drawer="search-filters"] [data-collection-filter-app-form]');
    const queryInput = form?.querySelector('input[name="q"]');
    if (queryInput) {
      queryInput.value = query;
      form.dataset.searchQuery = searchQuery;
    }
  };

  // Results may come from an internal title/tag query; always show the customer's text.
  const restoreSearchTerms = (page, query) => {
    const terms = page.querySelector('.js-search-terms');
    if (terms) terms.textContent = window.SolaceSearch.displayQuery(query);
    const quick = page.querySelector('.js-search-quick');
    if (quick) quick.dataset.query = query;
  };

  const preferRelevantResults = async (page) => {
    const currentUrl = window.location.href;
    const url = new URL(currentUrl);
    const query = url.searchParams.get('q')?.trim();
    page.dataset.resolvedQuery = query || '';
    updateSearchLinks(page, url, query || '');
    if (!query) return;

    const sectionUrl = new URL(currentUrl);
    const newest = !url.searchParams.get('sort_by') || url.searchParams.get('sort_by') === 'created-descending';
    if (newest) sectionUrl.searchParams.set('page', '1');
    if (sectionUrl.searchParams.get('sort_by') === 'created-descending') sectionUrl.searchParams.delete('sort_by');
    sectionUrl.searchParams.set('type', 'product');
    sectionUrl.searchParams.set('section_id', page.dataset.sectionId);
    page.setAttribute('aria-busy', 'true');

    try {
      const request = async (term) => {
        sectionUrl.searchParams.set('q', term);
        const html = await window.SolaceSearch.request(sectionUrl.href);
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const result = doc.querySelector('.js-search-page');
        if (!result) throw new Error('Search section missing');
        return result;
      };
      const resolved = await window.SolaceSearch.resolveQuery(query, async (term) => {
        const nextPage = await request(term);
        return { count: Number(nextPage.dataset.resultsCount), page: nextPage };
      });
      let resolvedQuery = resolved.query;
      const nextPage = resolved.result.page;
      if (page.isConnected && window.location.href === currentUrl) {
        const drawer = document.querySelector('[data-module-drawers-drawer="search-filters"]');
        const nextDrawer = nextPage.querySelector('[data-module-drawers-drawer="search-filters"]');
        if (drawer && nextDrawer) {
          if (page.contains(drawer)) page.after(drawer);
          drawer.replaceChildren(...nextDrawer.childNodes);
          nextDrawer.remove();
        }

        restoreSearchTerms(nextPage, query);
        page.replaceChildren(...nextPage.childNodes);
        page.dataset.resultsCount = nextPage.dataset.resultsCount;
        page.dataset.pageCount = nextPage.dataset.pageCount;
        resolvedQuery = sectionUrl.searchParams.get('q');
        page.dataset.resolvedQuery = resolvedQuery;
        updateSearchLinks(page, url, resolvedQuery);
        window.BAO?.application?.reinitialiseModules(page);
        if (drawer) drawer.dispatchEvent(new CustomEvent('shopify:section:load', { bubbles: true }));
      }
    } catch (error) {
      console.warn('[MainSearch] Preferred search error:', error);
      return false;
    } finally {
      page.removeAttribute('aria-busy');
    }
  };

  const countNativeResults = async (page) => {
    const url = new URL(window.location.href);
    const sort = url.searchParams.get('sort_by') || 'created-descending';
    if (sort === 'created-descending') return;
    const count = Number(page.dataset.resultsCount);
    const query = (url.searchParams.get('q') || '').trim();
    const resolved = page.dataset.resolvedQuery;
    let visibleCount = count;
    if (count && (resolved === query || resolved !== window.SolaceSearch.preferredQuery(query))) {
      const size = Number(page.dataset.pageSize) || 16;
      if (count <= size && (Number(url.searchParams.get('page')) || 1) === 1) {
        visibleCount = page.querySelectorAll('.js-search-product').length;
      } else {
        url.searchParams.set('q', resolved);
        visibleCount = (await window.SolaceSearch.loadIndex(url, { expectedCount: count })).products.length;
      }
    }
    window.SolaceSearch.applyVisibleCount(page, visibleCount);
  };

  const loadTerms = async (quick) => {
    const list = quick.querySelector('.js-search-quick-list');
    const query = quick.dataset.query?.trim();
    if (!list || !query) return;

    const limit = Math.min(Math.max(parseInt(quick.dataset.limit, 10) || 3, 1), 10);
    const endpoint = `${routesRoot()}search/suggest.json?q=${encodeURIComponent(query)}&resources[type]=query&resources[limit]=${limit}`;

    try {
      const response = await fetch(endpoint);
      if (!response.ok) throw new Error(`Suggest request failed: ${response.status}`);
      const json = await response.json();
      const terms = (json?.resources?.results?.queries || []).slice(0, limit);
      if (!terms.length) return;

      const current = query.toLowerCase();
      list.innerHTML = terms
        .map((item) => {
          const isActive = item.text.trim().toLowerCase() === current;
          return `<a href="${escapeHtml(termUrl(item))}" class="search-header__tag text-reg-12${isActive ? ' is-active' : ''}"${isActive ? ' aria-current="page"' : ''}>${escapeHtml(item.text)}</a>`;
        })
        .join('');
      quick.hidden = false;
    } catch (error) {
      console.warn('[MainSearch] Suggested terms error:', error);
    }
  };

  const initQuickSearch = (root) => {
    root.querySelectorAll('.js-search-quick').forEach((quick) => {
      if (quick.dataset.searchQuickInitialized === 'true') return;
      quick.dataset.searchQuickInitialized = 'true';

      loadTerms(quick);

      const toggle = quick.querySelector('.js-search-quick-toggle');
      if (!toggle) return;

      toggle.addEventListener('click', () => {
        const isOpen = quick.classList.toggle('is-open');
        toggle.setAttribute('aria-expanded', String(isOpen));
      });
    });
  };

  const init = (root) => {
    root.querySelectorAll('.js-search-page').forEach(async (page) => {
      if (page.dataset.searchPageInitialized === 'true') return;
      page.dataset.searchPageInitialized = 'true';

      try {
        if (await preferRelevantResults(page) === false) return;
        if (page.isConnected) {
          initQuickSearch(page);
          await window.SolaceSearch.sortNewest(page);
          await countNativeResults(page);
          updateSearchMetadata(page);
        }
      } catch (error) {
        console.warn('[MainSearch] Result count unavailable:', error);
      } finally {
        page.removeAttribute('data-search-pending');
        page.removeAttribute('aria-busy');
      }
    });
  };

  window.SolaceSearch.updateMetadata = updateSearchMetadata;
  init(document);
  document.addEventListener('shopify:section:load', (event) => init(event.target));
})();
