(() => {
  const { SolaceSearch: search } = window;
  class SearchNewest extends HTMLElement {
    constructor() {
      super();
      this.selectors = { grid: '.prd-List_Items', product: '.js-search-product', pagination: '.collection-pagination', title: '.search-header__title' };
      this.cards = new Map();
      this.onPopState = () => {
        const next = new URL(location.href);
        if (!this.url) return;
        const original = new URL(this.url);
        next.searchParams.delete('page');
        original.searchParams.delete('page');
        if (next.href === original.href) this.navigate(Number(new URL(location.href).searchParams.get('page')) || 1);
        else location.reload();
      };
      this.onPageHide = () => this.controller?.abort();
      this.onPageShow = (event) => {
        if (!event.persisted || !this.page || new URL(location.href).searchParams.get('sort_by') === 'relevance') return;
        if (this.products) this.navigate(Number(new URL(location.href).searchParams.get('page')) || 1);
        else this.start(this.page);
      };
    }

    connectedCallback() {
      window.addEventListener('popstate', this.onPopState);
      window.addEventListener('pagehide', this.onPageHide);
      window.addEventListener('pageshow', this.onPageShow);
    }

    disconnectedCallback() {
      this.controller?.abort();
      window.removeEventListener('popstate', this.onPopState);
      window.removeEventListener('pagehide', this.onPageHide);
      window.removeEventListener('pageshow', this.onPageShow);
      this.cards.clear();
    }

    async start(page) {
      this.page = page;
      this.url = new URL(location.href);
      this.size = Number(page.dataset.pageSize) || 16;
      this.controller?.abort();
      this.controller = new AbortController();
      const controller = this.controller;
      this.allowInitialCards = true;
      page.setAttribute('aria-busy', 'true');
      page.querySelectorAll(this.selectors.product).forEach((card) => this.cards.set(card.dataset.productId, card));
      try {
        const cards = [...this.cards.values()];
        // All matching cards are already available for a single-page search.
        // Sort locally without downloading an index or requesting cards again.
        this.products = Number(page.dataset.resultsCount) <= this.size && cards.length === Number(page.dataset.resultsCount)
          ? cards.map((card) => ({ id: card.dataset.productId, handle: card.dataset.productHandle, date: Number(card.dataset.createdAt) || 0 }))
            .sort((a, b) => b.date - a.date)
          : await this.loadIndex(false, controller.signal);
        if (controller.signal.aborted || !this.isConnected) return;
        await this.navigate(this.pendingPage ?? (Number(new URL(location.href).searchParams.get('page')) || 1));
        this.pendingPage = null;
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

    async loadIndex(force = false, signal = this.controller.signal) {
      const index = await search.loadIndex(this.sourceUrl(), {
        signal, force, expectedCount: force ? undefined : Number(this.page.dataset.resultsCount)
      });
      this.page.dataset.resultsCount = index.sourceCount;
      return index.products;
    }

    updateVisibleCount() {
      search.applyVisibleCount(this.page, this.products.length);
    }

    async loadCards(products, signal, useInitial = false) {
      const missing = useInitial ? products.filter((product) => !this.cards.has(product.id)) : products;
      // Revalidate each visible page server-side. Cached IDs must not bypass a
      // new remove-klevu tag, an unpublished product or a renamed handle.
      for (const product of missing) this.cards.delete(product.id);
      for (let offset = 0; offset < missing.length; offset += 20) {
        const url = new URL(this.url);
        url.search = '';
        url.searchParams.set('q', `__solace_cards__:${missing.slice(offset, offset + 20).map((product) => product.handle).join(',')}`);
        url.searchParams.set('section_id', this.page.dataset.sectionId);
        const html = await search.request(url.href, signal);
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('[data-search-cards] .js-search-product').forEach((card) => this.cards.set(card.dataset.productId, card));
      }
      if (products.some((product) => !this.cards.has(product.id))) {
        const error = new Error('Some products changed. Please retry.');
        error.code = 'STALE_INDEX';
        throw error;
      }
    }

    async navigate(number, focus = false, push = false) {
      if (!Array.isArray(this.products)) {
        this.pendingPage = number;
        return;
      }
      this.controller?.abort();
      this.controller = new AbortController();
      const controller = this.controller;
      this.page.setAttribute('aria-busy', 'true');
      const useInitial = this.allowInitialCards;
      this.allowInitialCards = false;
      try {
        // One fresh-index recovery is allowed when cached handles/visibility changed.
        for (let attempt = 0; attempt < 2; attempt++) {
          const pages = Math.max(1, Math.ceil(this.products.length / this.size));
          const current = Math.min(Math.max(1, Math.trunc(number) || 1), pages);
          const products = this.products.slice((current - 1) * this.size, current * this.size);
          try {
            await this.loadCards(products, controller.signal, attempt === 0 && useInitial);
          } catch (error) {
            if (controller.signal.aborted) return;
            if (error.code !== 'STALE_INDEX') throw error;
            search.invalidateIndex(this.sourceUrl());
            if (attempt) throw error;
            this.cards.clear();
            this.products = await this.loadIndex(true, controller.signal);
            continue;
          }
          if (controller.signal.aborted || !this.isConnected) return;
          this.render(products, current, pages);
          this.updateVisibleCount();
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
          const visible = new Set(products.map((product) => product.id));
          for (const id of this.cards.keys()) {
            if (this.cards.size <= this.size * 2) break;
            if (!visible.has(id)) this.cards.delete(id);
          }
          break;
        }
      } catch (error) {
        if (!controller.signal.aborted && error.name !== 'AbortError') this.showError(error, number);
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

    showError(error, requestedPage) {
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
        form?.dispatchEvent(new CustomEvent('search:applied-sort', { detail: { sort: 'relevance' } }));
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
      retry.addEventListener('click', () => {
        search.invalidateIndex(this.sourceUrl());
        const url = new URL(this.url);
        if (requestedPage) url.searchParams.set('page', requestedPage);
        location.assign(url.href);
      });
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
