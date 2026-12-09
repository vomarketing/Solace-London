(() => {
  const selectors = {
    product: '.js-search-product',
    list: '.clc-List',
    grid: '.prd-List_Items',
    pagination: '.collection-pagination',
    form: '[data-module-drawers-drawer="search-filters"] [data-collection-filter-app-form]'
  };

  // Stable ties preserve Shopify's relevance order. Dates are creation dates,
  // matching the collection's existing "New in" ordering.
  const sortProducts = (products) => [...new Map(products.map((product) => [product.dataset.productId, product])).values()]
    .sort((a, b) => Number(b.dataset.createdAt || 0) - Number(a.dataset.createdAt || 0));

  const pageItems = (products, pageNumber, pageSize) => {
    const pages = Math.max(1, Math.ceil(products.length / pageSize));
    const current = Math.min(Math.max(1, pageNumber), pages);
    return { current, pages, items: products.slice((current - 1) * pageSize, current * pageSize) };
  };

  const sortNewest = async (page) => {
    const originalUrl = window.location.href;
    const url = new URL(originalUrl);
    const sort = url.searchParams.get('sort_by') || 'created-descending';
    if (sort !== 'created-descending' || !url.searchParams.get('q')?.trim()) return;

    const form = document.querySelector(selectors.form);
    if (form) {
      form.dataset.defaultSort = 'created-descending';
      form.querySelectorAll('[name="sort_by"]').forEach((input) => {
        input.checked = input.value === 'created-descending';
      });
    }

    const pageCount = Number(page.dataset.pageCount) || 0;
    if (!pageCount) return;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    window.addEventListener('pagehide', cancel, { once: true });
    page.setAttribute('aria-busy', 'true');
    // Keep the header visible while broad searches load.
    page.removeAttribute('data-search-pending');
    const status = document.createElement('p');
    status.className = 'text-reg-12';
    status.setAttribute('role', 'status');
    status.textContent = 'Sorting newest first…';
    page.querySelector('.search-header').after(status);

    try {
      if (Number(page.dataset.resultsCount) > 25000) throw new Error('Search exceeds Shopify pagination limit');
      const sourceUrl = new URL(url);
      sourceUrl.searchParams.set('q', page.dataset.resolvedQuery || url.searchParams.get('q'));
      sourceUrl.searchParams.set('type', 'product');
      sourceUrl.searchParams.set('sort_by', 'relevance');
      sourceUrl.searchParams.set('section_id', page.dataset.sectionId);
      const batches = new Array(pageCount);
      let cursor = 0;
      // Bound parallel requests, and retain page order regardless of completion order.
      await Promise.all(Array.from({ length: Math.min(4, pageCount) }, async () => {
        while (cursor < pageCount) {
          const index = cursor++;
          if (page.dataset.searchResolved === 'true' && index + 1 === (Number(page.dataset.sourcePage) || 1)) {
            batches[index] = [...page.querySelectorAll(selectors.product)];
            continue;
          }
          const requestUrl = new URL(sourceUrl);
          requestUrl.searchParams.set('page', index + 1);
          const response = await fetch(requestUrl, { signal: controller.signal });
          if (!response.ok) throw new Error(`Search request failed: ${response.status}`);
          const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
          const result = doc.querySelector('.js-search-page');
          if (!result || Number(result.dataset.pageCount) !== pageCount) throw new Error('Search results changed during sorting');
          batches[index] = [...result.querySelectorAll(selectors.product)];
        }
      }));
      if (!page.isConnected || window.location.href !== originalUrl) return;
      const products = sortProducts(batches.flat());
      const pageSize = Number(page.dataset.pageSize) || 16;
      let list = page.querySelector(selectors.list);
      if (!list && products.length) {
        list = document.createElement('section');
        list.className = 'clc-List';
        page.querySelector('.search-empty')?.replaceWith(list);
      }
      if (!list) {
        status.remove();
        return;
      }
      let grid = list.querySelector(selectors.grid);
      if (!grid) {
        const wrapper = document.createElement('div');
        wrapper.className = 'prd-List';
        grid = document.createElement('div');
        grid.className = 'prd-List_Items prd-List_Items--3-col';
        wrapper.append(grid);
        list.prepend(wrapper);
      }
      const render = (requestedPage) => {
        const { current, pages, items } = pageItems(products, requestedPage, pageSize);
        grid.replaceChildren(...items);
        list.querySelector(selectors.pagination)?.remove();
        const navigation = document.createElement('nav');
        navigation.className = 'collection-pagination';
        navigation.setAttribute('aria-label', 'Pagination');
        const inner = document.createElement('div');
        inner.className = 'collection-pagination__inner';
        const link = (label, target, className) => {
          const element = document.createElement(target ? 'a' : 'span');
          element.className = className;
          element.textContent = label;
          if (target) {
            const targetUrl = new URL(url);
            targetUrl.searchParams.set('page', target);
            element.href = `${targetUrl.pathname}${targetUrl.search}`;
            element.addEventListener('click', (event) => {
              if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              history.pushState(history.state, '', element.href);
              render(target);
              page.scrollIntoView({ block: 'start' });
            });
          } else element.setAttribute('aria-disabled', 'true');
          return element;
        };
        inner.append(link('Prev', current > 1 ? current - 1 : null, 'collection-pagination__direction'));
        const numbers = document.createElement('ol');
        numbers.className = 'collection-pagination__pages';
        const visible = [...new Set([1, current - 1, current, current + 1, pages])].filter((n) => n > 0 && n <= pages).sort((a, b) => a - b);
        let previous = 0;
        for (const n of visible) {
          if (previous && n > previous + 1) {
            const gap = document.createElement('li');
            gap.className = 'collection-pagination__item';
            gap.textContent = '…';
            numbers.append(gap);
          }
          const item = document.createElement('li');
          item.className = 'collection-pagination__item';
          const number = link(String(n), n === current ? null : n, 'collection-pagination__link');
          if (n === current) {
            number.removeAttribute('aria-disabled');
            number.setAttribute('aria-current', 'page');
          }
          item.append(number);
          numbers.append(item);
          previous = n;
        }
        inner.append(numbers, link('Next', current < pages ? current + 1 : null, 'collection-pagination__direction'));
        navigation.append(inner);
        if (pages > 1) list.append(navigation);
        const title = page.querySelector('.search-header__title');
        title.replaceChildren(document.createTextNode(`Search for “${url.searchParams.get('q')}” (${products.length})`));
        page.dataset.resultsCount = products.length;
        const normalized = new URL(window.location.href);
        if ((Number(normalized.searchParams.get('page')) || 1) !== current) {
          normalized.searchParams.set('page', current);
          history.replaceState(history.state, '', normalized.href);
        }
        window.BAO?.application?.reinitialiseModules(page);
      };
      render(Number(url.searchParams.get('page')) || 1);
      // Back/forward uses the same complete result set without refetching.
      window.addEventListener('popstate', () => {
        const next = new URL(window.location.href);
        const before = new URL(url);
        next.searchParams.delete('page');
        before.searchParams.delete('page');
        if (next.href === before.href) render(Number(new URL(window.location.href).searchParams.get('page')) || 1);
        else window.location.reload();
      });
      status.remove();
    } catch (error) {
      controller.abort();
      if (error.name !== 'AbortError') {
        console.warn('[MainSearch] Newest sort failed:', error);
        status.textContent = 'Newest sorting is temporarily unavailable. Showing relevance order. ';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Retry';
        retry.addEventListener('click', () => window.location.reload());
        status.append(retry);
      }
    } finally {
      page.removeAttribute('aria-busy');
      window.removeEventListener('pagehide', cancel);
    }
  };

  Object.assign(window.SolaceSearch, { sortNewest, sortProducts, pageItems });
})();
