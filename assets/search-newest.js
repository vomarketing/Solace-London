(() => {
  const { SolaceSearch: search } = window;
  const wait = (milliseconds, signal) => new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, milliseconds);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });

  // Bounded retries for network errors, 429 and 5xx. Index loading uses at most two concurrent requests.
  const request = async (url, signal) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      const timeout = setTimeout(abort, 12000);
      let delay = 500 * 2 ** attempt;
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (response.ok) return response;
        const error = new Error(`Search request failed: ${response.status}`);
        error.permanent = response.status !== 429 && response.status < 500;
        const retryAfter = Number(response.headers.get('Retry-After'));
        if (retryAfter > 0) delay = Math.min(retryAfter * 1000, 5000);
        throw error;
      } catch (error) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (error.permanent || attempt === 2) throw new Error(error.message || 'Search unavailable');
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
      }
      await wait(delay, signal);
    }
  };

  class SearchNewest extends HTMLElement {
    constructor() {
      super();
      this.selectors = { grid: '.prd-List_Items', product: '.js-search-product', pagination: '.collection-pagination', title: '.search-header__title' };
      this.cards = new Map();
      this.onPopState = () => {
        const next = new URL(location.href);
        const original = new URL(this.url);
        next.searchParams.delete('page');
        original.searchParams.delete('page');
        if (next.href === original.href) this.navigate(Number(new URL(location.href).searchParams.get('page')) || 1);
        else location.reload();
      };
      this.onPageHide = () => this.controller?.abort();
    }

    connectedCallback() {
      window.addEventListener('popstate', this.onPopState);
      window.addEventListener('pagehide', this.onPageHide);
    }

    disconnectedCallback() {
      this.controller?.abort();
      window.removeEventListener('popstate', this.onPopState);
      window.removeEventListener('pagehide', this.onPageHide);
      this.cards.clear();
    }

    async start(page) {
      this.page = page;
      this.url = new URL(location.href);
      this.size = Number(page.dataset.pageSize) || 16;
      this.controller = new AbortController();
      page.querySelectorAll(this.selectors.product).forEach((card) => this.cards.set(card.dataset.productId, card));
      try {
        const cards = [...this.cards.values()];
        // All matching cards are already available for a single-page search.
        // Sort locally without downloading an index or requesting cards again.
        this.products = Number(page.dataset.resultsCount) <= this.size && cards.length === Number(page.dataset.resultsCount)
          ? cards.map((card) => ({ id: card.dataset.productId, date: Number(card.dataset.createdAt) || 0 }))
            .sort((a, b) => b.date - a.date)
          : await this.loadIndex();
        this.updateVisibleCount();
        await this.navigate(Number(this.url.searchParams.get('page')) || 1);
      } catch (error) {
        if (error.name !== 'AbortError') this.showError(error);
      }
    }

    sourceUrl() {
      const url = new URL(this.url);
      url.searchParams.set('q', this.page.dataset.resolvedQuery);
      url.searchParams.set('type', 'product');
      url.searchParams.set('sort_by', 'relevance');
      url.searchParams.delete('section_id');
      url.searchParams.delete('page');
      return url;
    }

    async loadIndex() {
      const url = this.sourceUrl();
      url.searchParams.set('view', 'index');
      const key = `solace:newest:v2:${window.Shopify?.country || ''}:${window.Shopify?.currency?.active || ''}:${url.href}`;
      try {
        const cached = JSON.parse(sessionStorage.getItem(key));
        if (cached?.expires > Date.now() && cached.sourceCount === Number(this.page.dataset.resultsCount)
          && Array.isArray(cached.products) && Number.isInteger(cached.excludedCount) && cached.excludedCount >= 0
          && cached.products.length + cached.excludedCount === cached.sourceCount) return cached.products;
      } catch (_) { /* Storage can be unavailable in private browsing. */ }
      const signal = this.controller.signal;
      const loadPage = async (number, expectedPages) => {
        const pageUrl = new URL(url);
        pageUrl.searchParams.set('page', number);
        const response = await request(pageUrl.href, signal);
        const data = await response.json();
        // Storefront search exposes at most 1,000 results. At the boundary we
        // cannot establish completeness, so retain Shopify's native ordering.
        if (data.count >= 1000) {
          const error = new Error('Please narrow your search to use newest sorting.');
          error.code = 'SEARCH_LIMIT';
          throw error;
        }
        if (!Array.isArray(data.products) || !Number.isInteger(data.pages) || data.pages < 1 || data.pages > 20) throw new Error('Invalid search index');
        if (!Number.isInteger(data.excludedCount) || data.excludedCount < 0 || !Number.isInteger(data.scannedCount)
          || data.scannedCount < 0 || data.scannedCount > 50 || data.products.length + data.excludedCount !== data.scannedCount) throw new Error('Invalid search index counts');
        if (data.count !== Number(this.page.dataset.resultsCount) || (expectedPages && data.pages !== expectedPages)) throw new Error('Search changed while loading. Please retry.');
        return data;
      };
      const first = await loadPage(1);
      const batches = [first];
      let nextPage = 2;
      try {
        await Promise.all(Array.from({ length: Math.min(2, first.pages - 1) }, async () => {
          while (nextPage <= first.pages) {
            if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const number = nextPage++;
            const data = await loadPage(number, first.pages);
            batches[number - 1] = data;
          }
        }));
      } catch (error) {
        this.controller.abort();
        throw error;
      }
      // Keep source-page order for stable date ties, regardless of completion order.
      const products = batches.flatMap((batch) => batch.products);
      const excludedCount = batches.reduce((total, batch) => total + batch.excludedCount, 0);
      const scannedCount = batches.reduce((total, batch) => total + batch.scannedCount, 0);
      const sorted = [...new Map(products.map((product) => [product.id, product])).values()].sort((a, b) => b.date - a.date);
      // Excluded products still belong to Shopify's raw result count. Verify
      // every source result was accounted for, without expecting it to be visible.
      if (scannedCount !== Number(this.page.dataset.resultsCount) || sorted.length + excludedCount !== scannedCount) throw new Error('Incomplete search index');
      try {
        sessionStorage.setItem(key, JSON.stringify({ products: sorted, sourceCount: scannedCount, excludedCount, expires: Date.now() + 600000 }));
      } catch (_) { /* Continue without caching if storage is full. */ }
      return sorted;
    }

    updateVisibleCount() {
      const count = this.products.length;
      this.page.dataset.visibleResultsCount = count;
      const headingCount = this.page.querySelector('.js-search-count');
      if (headingCount) headingCount.textContent = count;
      const form = document.querySelector('[data-module-drawers-drawer="search-filters"] [data-collection-filter-app-form]');
      form?.dispatchEvent(new CustomEvent('search:visible-count', { detail: { count } }));
    }

    async loadCards(products) {
      const missing = products.filter((product) => !this.cards.has(product.id));
      // all_products supports 20 unique handles per Liquid render. Fetch only
      // missing cards from the requested sorted page, preserving theme settings.
      for (let offset = 0; offset < missing.length; offset += 20) {
        const url = new URL(this.url);
        url.search = '';
        url.searchParams.set('q', `__solace_cards__:${missing.slice(offset, offset + 20).map((product) => product.handle).join(',')}`);
        url.searchParams.set('section_id', this.page.dataset.sectionId);
        const response = await request(url.href, this.controller.signal);
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        doc.querySelectorAll(this.selectors.product).forEach((card) => this.cards.set(card.dataset.productId, card));
      }
      if (products.some((product) => !this.cards.has(product.id))) throw new Error('Some products changed. Please retry.');
    }

    async navigate(number, focus = false, push = false) {
      this.controller?.abort();
      this.controller = new AbortController();
      const controller = this.controller;
      this.page.setAttribute('aria-busy', 'true');
      const pages = Math.max(1, Math.ceil(this.products.length / this.size));
      const current = Math.min(Math.max(1, number), pages);
      const products = this.products.slice((current - 1) * this.size, current * this.size);
      try {
        await this.loadCards(products);
        if (controller.signal.aborted || !this.isConnected) return;
        this.render(products, current, pages);
        const url = new URL(this.url);
        url.searchParams.set('page', current);
        if (push) history.pushState(history.state, '', url.href);
        else if (current !== number) history.replaceState(history.state, '', url.href);
        if (focus) {
          const title = this.page.querySelector(this.selectors.title);
          title.setAttribute('tabindex', '-1');
          title.focus({ preventScroll: true });
          title.scrollIntoView({ block: 'start' });
        }
        // Retain at most the current page plus one additional page of cards.
        const visible = new Set(products.map((product) => product.id));
        for (const id of this.cards.keys()) {
          if (this.cards.size <= this.size * 2) break;
          if (!visible.has(id)) this.cards.delete(id);
        }
      } catch (error) {
        if (error.name !== 'AbortError') this.showError(error);
      } finally {
        if (this.controller === controller) this.page.removeAttribute('aria-busy');
      }
    }

    render(products, current, pages) {
      this.querySelector('[role="status"]')?.remove();
      if (!this.products.length) {
        this.page.querySelector('.clc-List')?.remove();
        if (!this.page.querySelector('.search-empty')) {
          const template = this.page.querySelector('.js-search-empty-template');
          if (template) this.page.querySelector('.lyt-Container').append(template.content.cloneNode(true));
        }
        this.rendered = true;
        return;
      }
      this.page.querySelector('.search-empty')?.remove();
      let grid = this.page.querySelector(this.selectors.grid);
      if (!grid) {
        let list = this.page.querySelector('.clc-List');
        if (!list) {
          list = document.createElement('section');
          list.className = `clc-List clc-List--mobile-columns-${this.page.dataset.mobileColumns || '2'}`;
          this.page.querySelector('.lyt-Container').append(list);
        }
        list.innerHTML = '<div class="prd-List"><div class="prd-List_Items prd-List_Items--3-col"></div></div>';
        grid = list.querySelector(this.selectors.grid);
      }
      this.rendered = true;
      grid.replaceChildren(...products.map((product) => this.cards.get(product.id)));
      this.page.querySelector(this.selectors.pagination)?.remove();
      if (pages > 1) grid.closest('.clc-List').append(this.pagination(current, pages));
      window.BAO?.application?.reinitialiseModules(grid.parentElement);
    }

    pagination(current, pages) {
      const nav = document.createElement('nav');
      nav.className = 'collection-pagination';
      nav.setAttribute('aria-label', 'Pagination');
      const inner = document.createElement('div');
      inner.className = 'collection-pagination__inner';
      inner.append(this.pageLink('Prev', current > 1 ? current - 1 : null, 'direction'));
      const numbers = document.createElement('ol');
      numbers.className = 'collection-pagination__pages';
      const visible = [...new Set([1, current - 1, current, current + 1, pages])].filter((n) => n > 0 && n <= pages).sort((a, b) => a - b);
      let previous = 0;
      for (const number of visible) {
        if (previous && number > previous + 1) {
          const gap = document.createElement('li');
          gap.className = 'collection-pagination__item';
          gap.innerHTML = '<span class="collection-pagination__ellipsis">…</span>';
          numbers.append(gap);
        }
        const item = document.createElement('li');
        item.className = 'collection-pagination__item';
        const link = this.pageLink(String(number), number === current ? null : number, 'link');
        if (number === current) {
          link.removeAttribute('aria-disabled');
          link.setAttribute('aria-current', 'page');
        }
        item.append(link);
        numbers.append(item);
        previous = number;
      }
      inner.append(numbers, this.pageLink('Next', current < pages ? current + 1 : null, 'direction'));
      nav.append(inner);
      return nav;
    }

    pageLink(label, target, kind) {
      const link = document.createElement(target ? 'a' : 'span');
      link.className = `collection-pagination__${kind}`;
      link.textContent = label;
      if (!target) link.setAttribute('aria-disabled', 'true');
      else {
        const url = new URL(this.url);
        url.searchParams.set('page', target);
        link.href = url.href;
        link.addEventListener('click', (event) => {
          if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          this.navigate(target, true, true);
        });
      }
      return link;
    }

    showError(error) {
      console.warn('[SearchNewest]', error);
      let status = this.querySelector('[role="status"]');
      if (!status) {
        status = document.createElement('p');
        status.className = 'search-page__notice text-reg-12';
        status.setAttribute('role', 'status');
        this.append(status);
      }
      if (!this.rendered) {
        // The initial Liquid response is page one in relevance order. Make its
        // URL, controls and pagination agree when newest cannot be completed.
        const fallbackUrl = new URL(this.url);
        fallbackUrl.searchParams.set('sort_by', 'relevance');
        fallbackUrl.searchParams.set('page', '1');
        history.replaceState(history.state, '', fallbackUrl.href);
        const form = document.querySelector('[data-module-drawers-drawer="search-filters"] [data-collection-filter-app-form]');
        form?.querySelectorAll('[name="sort_by"]').forEach((input) => { input.checked = input.value === 'relevance'; });
        form?.dispatchEvent(new Event('change', { bubbles: true }));
        this.page.querySelectorAll(`${this.selectors.pagination} a`).forEach((link) => {
          const target = new URL(link.href);
          target.searchParams.set('sort_by', 'relevance');
          link.href = target.href;
        });
      }
      const message = error.code === 'SEARCH_LIMIT'
        ? 'Please narrow your search to sort by newest. Showing relevance order. '
        : this.rendered ? 'Unable to load this page. Your previous results are still displayed. ' : 'Newest sorting is temporarily unavailable. Showing relevance order. ';
      status.replaceChildren(document.createTextNode(message));
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'search-page__retry';
      retry.textContent = 'Retry';
      retry.addEventListener('click', () => location.assign(this.url.href));
      const fallback = document.createElement('a');
      const url = new URL(this.url);
      url.searchParams.set('sort_by', 'relevance');
      url.searchParams.delete('page');
      fallback.href = url.href;
      fallback.textContent = 'Sort by relevance';
      if (error.code !== 'SEARCH_LIMIT') status.append(retry, document.createTextNode(' · '));
      status.append(fallback);
      this.page.removeAttribute('aria-busy');
    }
  }

  if (!customElements.get('search-newest')) customElements.define('search-newest', SearchNewest);
  Object.assign(search, {
    request,
    async sortNewest(page) {
      const url = new URL(location.href);
      if ((url.searchParams.get('sort_by') || 'created-descending') !== 'created-descending' || !Number(page.dataset.resultsCount)) return;
      page.querySelector('search-newest')?.remove();
      const component = document.createElement('search-newest');
      page.querySelector('.search-header').after(component);
      await component.start(page);
    }
  });
})();
